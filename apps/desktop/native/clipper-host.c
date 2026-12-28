// lydie-clipper-host: the native messaging host of the web clipper. A browser starts it and
// speaks length-prefixed JSON on stdin/stdout; it passes those bytes to the running app over a
// local socket (a named pipe on Windows) and back, without reading them. The app does everything
// else, so this stays small and never needs to change with the protocol.
//
// It reads `host.conf`, written by the app next to this binary:
//   socket=<socket path or pipe name>   secret=<sent first, so only this relay is taken>
//   launch=<argv item> (repeated)       env=<KEY=VALUE> (repeated, for the started app)
//   cached=<file with the folders the app last listed>
// When the app is not running it says so (with those folders), and starts the app when the
// extension asks with exactly RELAY_LAUNCH.

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
#endif

#define MAX_LINES 64
#define MAX_LINE 4096
#define MAX_CACHED (256 * 1024)
#define MAX_IDLE_FRAME (64 * 1024)
#define LAUNCH_WAIT_MS 20000
static const char RELAY_LAUNCH[] = "{\"type\":\"launch\"}";

static char conf_socket[MAX_LINE];
static char conf_secret[MAX_LINE];
static char conf_cached[MAX_LINE];
static char *conf_launch[MAX_LINES + 1];
static int conf_launch_count;
static char *conf_env[MAX_LINES];
static int conf_env_count;

#ifdef _WIN32
typedef HANDLE conn_t;
#define NO_CONN INVALID_HANDLE_VALUE
#else
typedef int conn_t;
#define NO_CONN (-1)
#endif

// ---- Raw I/O: never stdio, whose buffers would hold bytes across the switch to relaying

#ifdef _WIN32
// The pipe is opened for overlapped I/O: on a synchronous handle a pending read blocks writes from
// the other thread.
static long overlapped_io(HANDLE handle, void *data, DWORD size, BOOL writing) {
  OVERLAPPED o;
  memset(&o, 0, sizeof o);
  o.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (!o.hEvent) return -1;
  DWORD n = 0;
  BOOL ok = writing ? WriteFile(handle, data, size, NULL, &o) : ReadFile(handle, data, size, NULL, &o);
  if (!ok && GetLastError() != ERROR_IO_PENDING) n = (DWORD)-1;
  else if (!GetOverlappedResult(handle, &o, &n, TRUE)) n = (DWORD)-1;
  CloseHandle(o.hEvent);
  return n == (DWORD)-1 ? -1 : (long)n;
}
#endif

static long in_read(void *data, size_t size) {
#ifdef _WIN32
  DWORD n = 0;
  if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), data, (DWORD)size, &n, NULL)) return -1;
  return (long)n;
#else
  for (;;) {
    ssize_t n = read(0, data, size);
    if (n < 0 && errno == EINTR) continue;
    return (long)n;
  }
#endif
}

static int in_read_exact(void *data, size_t size) {
  char *p = (char *)data;
  while (size > 0) {
    long n = in_read(p, size);
    if (n <= 0) return -1;
    p += n;
    size -= (size_t)n;
  }
  return 0;
}

static int out_write(const void *data, size_t size) {
  const char *p = (const char *)data;
  while (size > 0) {
#ifdef _WIN32
    DWORD n = 0;
    if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), p, (DWORD)size, &n, NULL) || n == 0) return -1;
#else
    ssize_t n = write(1, p, size);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
#endif
    p += n;
    size -= (size_t)n;
  }
  return 0;
}

static int out_frame(const char *json, size_t size) {
  unsigned int length = (unsigned int)size;
  if (out_write(&length, 4) != 0) return -1;
  return out_write(json, size);
}

static void relay_state(const char *state) {
  char json[128];
  int n = snprintf(json, sizeof json, "{\"type\":\"relay\",\"state\":\"%s\"}", state);
  out_frame(json, (size_t)n);
}

// Appends `text` to `out` as a JSON string. Returns the new length, or -1 when it does not fit.
static long json_string(char *out, long at, long cap, const char *text) {
  if (at + 2 >= cap) return -1;
  out[at++] = '"';
  for (const unsigned char *c = (const unsigned char *)text; *c; c++) {
    if (at + 7 >= cap) return -1;
    if (*c == '"' || *c == '\\') {
      out[at++] = '\\';
      out[at++] = (char)*c;
    } else if (*c < 0x20) {
      at += snprintf(out + at, (size_t)(cap - at), "\\u%04x", *c);
    } else {
      out[at++] = (char)*c;
    }
  }
  out[at++] = '"';
  return at;
}

// ---- Where this binary is, and its configuration

static int self_dir(char *out, size_t cap) {
#ifdef _WIN32
  wchar_t wide[MAX_PATH * 4];
  DWORD n = GetModuleFileNameW(NULL, wide, (DWORD)(sizeof wide / sizeof wide[0]));
  if (n == 0 || n >= sizeof wide / sizeof wide[0]) return -1;
  if (!WideCharToMultiByte(CP_UTF8, 0, wide, -1, out, (int)cap, NULL, NULL)) return -1;
  char *slash = strrchr(out, '\\');
#else
#ifdef __APPLE__
  uint32_t size = (uint32_t)cap;
  if (_NSGetExecutablePath(out, &size) != 0) return -1;
#else
  ssize_t n = readlink("/proc/self/exe", out, cap - 1);
  if (n <= 0) return -1;
  out[n] = 0;
#endif
  char *slash = strrchr(out, '/');
#endif
  if (!slash) return -1;
  *slash = 0;
  return 0;
}

static void read_conf(const char *dir) {
  char path[MAX_LINE + 32];
#ifdef _WIN32
  snprintf(path, sizeof path, "%s\\host.conf", dir);
  wchar_t wide[MAX_LINE + 32];
  if (!MultiByteToWideChar(CP_UTF8, 0, path, -1, wide, MAX_LINE + 32)) return;
  FILE *file = _wfopen(wide, L"rb");
#else
  snprintf(path, sizeof path, "%s/host.conf", dir);
  FILE *file = fopen(path, "rb");
#endif
  if (!file) return;
  char line[MAX_LINE];
  while (fgets(line, sizeof line, file)) {
    size_t n = strlen(line);
    while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
    char *eq = strchr(line, '=');
    if (!eq) continue;
    *eq = 0;
    const char *value = eq + 1;
    if (strcmp(line, "socket") == 0) {
      snprintf(conf_socket, sizeof conf_socket, "%s", value);
    } else if (strcmp(line, "secret") == 0) {
      snprintf(conf_secret, sizeof conf_secret, "%s", value);
    } else if (strcmp(line, "cached") == 0) {
      snprintf(conf_cached, sizeof conf_cached, "%s", value);
    } else if (strcmp(line, "launch") == 0 && conf_launch_count < MAX_LINES) {
      conf_launch[conf_launch_count++] = strdup(value);
    } else if (strcmp(line, "env") == 0 && conf_env_count < MAX_LINES) {
      conf_env[conf_env_count++] = strdup(value);
    }
  }
  conf_launch[conf_launch_count] = NULL;
  fclose(file);
}

// ---- Connecting to the app

#ifndef _WIN32
// The app's rule too (`isPrivateFolder` in clipper-setup.ts): in a shared temp folder, someone else
// could have made the socket's folder first and be listening there for the secret and the clips.
static int is_private_folder(const char *path) {
  struct stat info;
  if (lstat(path, &info) != 0) return 0;
  return S_ISDIR(info.st_mode) && info.st_uid == geteuid() && (info.st_mode & 077) == 0;
}
#endif

static conn_t connect_app(void) {
  if (!conf_socket[0]) return NO_CONN;
#ifdef _WIN32
  wchar_t name[MAX_LINE];
  if (!MultiByteToWideChar(CP_UTF8, 0, conf_socket, -1, name, MAX_LINE)) return NO_CONN;
  // Whoever serves the pipe may learn who we are, not act as us.
  DWORD flags = FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION;
  for (int tries = 0; tries < 20; tries++) {
    HANDLE pipe =
        CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, flags, NULL);
    if (pipe != INVALID_HANDLE_VALUE) return pipe;
    if (GetLastError() != ERROR_PIPE_BUSY) return NO_CONN;
    WaitNamedPipeW(name, 100);
  }
  return NO_CONN;
#else
  struct sockaddr_un address;
  memset(&address, 0, sizeof address);
  address.sun_family = AF_UNIX;
  const char *target = conf_socket;
  char folder[MAX_LINE];
  snprintf(folder, sizeof folder, "%s", conf_socket);
  char *slash = strrchr(folder, '/');
  if (!slash) return NO_CONN;
  *slash = 0;
  if (!is_private_folder(folder)) return NO_CONN;
  // A path longer than sun_path is reached from its folder.
  if (strlen(conf_socket) >= sizeof address.sun_path) {
    if (chdir(folder) != 0) return NO_CONN;
    target = slash + 1;
    if (strlen(target) >= sizeof address.sun_path) return NO_CONN;
  }
  memcpy(address.sun_path, target, strlen(target));
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return NO_CONN;
  if (connect(fd, (struct sockaddr *)&address, sizeof address) != 0) {
    close(fd);
    return NO_CONN;
  }
  return fd;
#endif
}

static int conn_write(conn_t conn, const void *data, size_t size) {
  const char *p = (const char *)data;
  while (size > 0) {
#ifdef _WIN32
    long n = overlapped_io(conn, (void *)p, (DWORD)size, TRUE);
#else
    ssize_t n = write(conn, p, size);
    if (n < 0 && errno == EINTR) continue;
#endif
    if (n <= 0) return -1;
    p += n;
    size -= (size_t)n;
  }
  return 0;
}

static long conn_read(conn_t conn, void *data, size_t size) {
#ifdef _WIN32
  return overlapped_io(conn, data, (DWORD)size, FALSE);
#else
  for (;;) {
    ssize_t n = read(conn, data, size);
    if (n < 0 && errno == EINTR) continue;
    return (long)n;
  }
#endif
}

// The first frame on the connection: the secret, and the arguments the browser started us with
// (Chrome: the extension's origin; Firefox: the manifest's path and the add-on's id).
static int send_handshake(conn_t conn, int argc, char **argv) {
  static char json[MAX_LINE * 4];
  long cap = (long)sizeof json;
  long at = snprintf(json, (size_t)cap, "{\"type\":\"relay\",\"secret\":");
  at = json_string(json, at, cap, conf_secret);
  if (at < 0 || at + 16 >= cap) return -1;
  at += snprintf(json + at, (size_t)(cap - at), ",\"args\":[");
  for (int i = 1; i < argc && i < 8; i++) {
    if (i > 1) json[at++] = ',';
    at = json_string(json, at, cap, argv[i]);
    if (at < 0 || at + 4 >= cap) return -1;
  }
  json[at++] = ']';
  json[at++] = '}';
  unsigned int length = (unsigned int)at;
  if (conn_write(conn, &length, 4) != 0) return -1;
  return conn_write(conn, json, (size_t)at);
}

// ---- Starting the app

static void sleep_ms(int ms) {
#ifdef _WIN32
  Sleep((DWORD)ms);
#else
  struct timespec t = {ms / 1000, (long)(ms % 1000) * 1000000L};
  nanosleep(&t, NULL);
#endif
}

#ifdef _WIN32
static void append_quoted(wchar_t *out, size_t cap, const wchar_t *arg) {
  // CommandLineToArgvW's rules: backslashes double only before a quote.
  size_t at = wcslen(out);
  if (at + 2 >= cap) return;
  if (at > 0) out[at++] = L' ';
  out[at++] = L'"';
  for (const wchar_t *c = arg;; c++) {
    size_t slashes = 0;
    while (*c == L'\\') {
      slashes++;
      c++;
    }
    size_t repeat = *c == 0 ? slashes * 2 : *c == L'"' ? slashes * 2 + 1 : slashes;
    for (size_t i = 0; i < repeat && at + 1 < cap; i++) out[at++] = L'\\';
    if (*c == 0) break;
    if (at + 1 < cap) out[at++] = *c;
  }
  if (at + 1 < cap) out[at++] = L'"';
  out[at] = 0;
}
#endif

static int launch_app(void) {
  if (conf_launch_count == 0) return -1;
#ifdef _WIN32
  static wchar_t command[32768];
  command[0] = 0;
  for (int i = 0; i < conf_launch_count; i++) {
    wchar_t arg[MAX_LINE];
    if (!MultiByteToWideChar(CP_UTF8, 0, conf_launch[i], -1, arg, MAX_LINE)) return -1;
    append_quoted(command, sizeof command / sizeof command[0], arg);
  }
  for (int i = 0; i < conf_env_count; i++) {
    wchar_t pair[MAX_LINE];
    if (!MultiByteToWideChar(CP_UTF8, 0, conf_env[i], -1, pair, MAX_LINE)) continue;
    wchar_t *eq = wcschr(pair, L'=');
    if (!eq) continue;
    *eq = 0;
    SetEnvironmentVariableW(pair, eq + 1);
  }
  STARTUPINFOW startup;
  PROCESS_INFORMATION process;
  memset(&startup, 0, sizeof startup);
  startup.cb = sizeof startup;
  // The browser runs hosts in a job that ends with them: the app must leave it.
  DWORD flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB;
  BOOL ok = CreateProcessW(NULL, command, NULL, NULL, FALSE, flags, NULL, NULL, &startup, &process);
  if (!ok) {
    flags &= ~(DWORD)CREATE_BREAKAWAY_FROM_JOB;
    ok = CreateProcessW(NULL, command, NULL, NULL, FALSE, flags, NULL, NULL, &startup, &process);
  }
  if (!ok) return -1;
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  return 0;
#else
  // Closed by a successful exec, so it carries a byte only when the app could not be started.
  int failed[2];
  if (pipe(failed) != 0) return -1;
  fcntl(failed[0], F_SETFD, FD_CLOEXEC);
  fcntl(failed[1], F_SETFD, FD_CLOEXEC);
  // Twice forked and in a session of its own, so the browser closing this relay leaves it running.
  pid_t child = fork();
  if (child < 0) {
    close(failed[0]);
    close(failed[1]);
    return -1;
  }
  if (child == 0) {
    setsid();
    pid_t app = fork();
    if (app < 0) _exit(write(failed[1], "x", 1) == 1 ? 0 : 1);
    if (app > 0) _exit(0);
    int null = open("/dev/null", O_RDWR);
    if (null >= 0) {
      dup2(null, 0);
      dup2(null, 1);
      dup2(null, 2);
    }
    for (int i = 0; i < conf_env_count; i++) putenv(conf_env[i]);
    execv(conf_launch[0], conf_launch);
    _exit(write(failed[1], "x", 1) == 1 ? 127 : 126);
  }
  close(failed[1]);
  int status = 0;
  waitpid(child, &status, 0);
  char byte;
  ssize_t n;
  do {
    n = read(failed[0], &byte, 1);
  } while (n < 0 && errno == EINTR);
  close(failed[0]);
  return n == 0 ? 0 : -1;
#endif
}

// ---- Reading frames while the app is not there

// Waits for the extension to ask for the app (RELAY_LAUNCH); everything else is dropped, since
// nothing can answer it. Returns 0 when asked, -1 when the browser closed the port.
static int wait_for_launch(void) {
  static char frame[MAX_IDLE_FRAME];
  for (;;) {
    unsigned int length = 0;
    if (in_read_exact(&length, 4) != 0) return -1;
    if (length <= sizeof frame) {
      if (in_read_exact(frame, length) != 0) return -1;
      if (length == sizeof RELAY_LAUNCH - 1 && memcmp(frame, RELAY_LAUNCH, length) == 0) return 0;
    } else {
      while (length > 0) {
        size_t chunk = length < sizeof frame ? length : sizeof frame;
        if (in_read_exact(frame, chunk) != 0) return -1;
        length -= (unsigned int)chunk;
      }
    }
  }
}

static void say_not_running(void) {
  static char json[MAX_CACHED + 128];
  long at = snprintf(json, sizeof json, "{\"type\":\"relay\",\"state\":\"not-running\",\"cached\":");
  long cached = 0;
  if (conf_cached[0]) {
#ifdef _WIN32
    wchar_t wide[MAX_LINE];
    FILE *file = MultiByteToWideChar(CP_UTF8, 0, conf_cached, -1, wide, MAX_LINE)
                     ? _wfopen(wide, L"rb")
                     : NULL;
#else
    FILE *file = fopen(conf_cached, "rb");
#endif
    if (file) {
      cached = (long)fread(json + at, 1, MAX_CACHED, file);
      // A file that does not fit is left out rather than cut (the browser would drop the port).
      if (cached >= MAX_CACHED || fgetc(file) != EOF) cached = 0;
      fclose(file);
    }
  }
  if (cached > 0 && json[at] == '{') {
    at += cached;
  } else {
    at += snprintf(json + at, sizeof json - (size_t)at, "null");
  }
  json[at++] = '}';
  out_frame(json, (size_t)at);
}

// ---- Relaying

#ifdef _WIN32
static DWORD WINAPI app_to_browser(LPVOID param) {
  HANDLE pipe = (HANDLE)param;
  static char buffer[65536];
  long n;
  while ((n = conn_read(pipe, buffer, sizeof buffer)) > 0) {
    if (out_write(buffer, (size_t)n) != 0) break;
  }
  ExitProcess(0);
  return 0;
}

static void relay(conn_t conn) {
  HANDLE thread = CreateThread(NULL, 0, app_to_browser, conn, 0, NULL);
  if (!thread) return;
  static char buffer[65536];
  long n;
  while ((n = in_read(buffer, sizeof buffer)) > 0) {
    if (conn_write(conn, buffer, (size_t)n) != 0) break;
  }
}
#else
static void relay(conn_t conn) {
  static char buffer[65536];
  struct pollfd fds[2] = {{0, POLLIN, 0}, {conn, POLLIN, 0}};
  for (;;) {
    if (poll(fds, 2, -1) < 0) {
      if (errno == EINTR) continue;
      return;
    }
    if (fds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
      long n = in_read(buffer, sizeof buffer);
      if (n <= 0 || conn_write(conn, buffer, (size_t)n) != 0) return;
    }
    if (fds[1].revents & (POLLIN | POLLHUP | POLLERR)) {
      long n = conn_read(conn, buffer, sizeof buffer);
      if (n <= 0 || out_write(buffer, (size_t)n) != 0) return;
    }
  }
}
#endif

int main(int argc, char **argv) {
#ifndef _WIN32
  signal(SIGPIPE, SIG_IGN);
#endif
  char dir[MAX_LINE];
  if (self_dir(dir, sizeof dir) != 0) return 1;
  read_conf(dir);

  conn_t conn = connect_app();
  if (conn == NO_CONN) {
    say_not_running();
    if (wait_for_launch() != 0) return 0;
    // Opened by the person meanwhile: on macOS, starting a running app again opens a window.
    conn = connect_app();
    if (conn == NO_CONN && launch_app() != 0) {
      relay_state("no-app");
      return 0;
    }
    relay_state("starting");
    for (int waited = 0; conn == NO_CONN && waited < LAUNCH_WAIT_MS; waited += 100) {
      sleep_ms(100);
      conn = connect_app();
    }
    if (conn == NO_CONN) {
      relay_state("no-app");
      return 0;
    }
  }
  if (send_handshake(conn, argc, argv) != 0) return 1;
  relay(conn);
  return 0;
}
