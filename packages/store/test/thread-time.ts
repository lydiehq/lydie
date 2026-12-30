// This thread's processor time, in milliseconds. Linux adds to a thread's only at its scheduler's tick, every
// 4 ms on a server: work shorter than that took none. Asking for the whole process's first brings it up to
// date. (`clock_gettime` would say it at once, but Bun calls no C without its compilers.)
export function threadTime(): number {
  if (process.platform === "linux") process.cpuUsage();
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
