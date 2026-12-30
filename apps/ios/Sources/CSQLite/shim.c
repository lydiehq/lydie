#include "CSQLite.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int proof_allow_extensions(sqlite3 *db) {
  return sqlite3_db_config(db, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 1, NULL);
}
int proof_bind_text(sqlite3_stmt *stmt, int at, const char *text, int length) {
  return sqlite3_bind_text(stmt, at, text, length, SQLITE_TRANSIENT);
}
int proof_bind_blob(sqlite3_stmt *stmt, int at, const void *bytes, int length) {
  return sqlite3_bind_blob(stmt, at, bytes, length, SQLITE_TRANSIENT);
}

static int room(ProofRows *out, size_t more) {
  if (out->length + more + 1 <= out->room) return 1;
  size_t next = out->room ? out->room : 4096;
  while (next < out->length + more + 1) next *= 2;
  char *text = realloc(out->text, next);
  if (!text) return 0;
  out->text = text;
  out->room = next;
  return 1;
}
static int put(ProofRows *out, const char *bytes, size_t count) {
  if (!room(out, count)) return 0;
  memcpy(out->text + out->length, bytes, count);
  out->length += count;
  return 1;
}
static int put_string(ProofRows *out, const unsigned char *text, size_t count) {
  // At most six characters for each byte.
  if (!room(out, count * 6 + 2)) return 0;
  char *to = out->text + out->length;
  *to++ = '"';
  for (size_t i = 0; i < count; i++) {
    unsigned char c = text[i];
    if (c == '"' || c == '\\') {
      *to++ = '\\';
      *to++ = (char)c;
    } else if (c < 0x20) {
      static const char hex[] = "0123456789abcdef";
      *to++ = '\\'; *to++ = 'u'; *to++ = '0'; *to++ = '0';
      *to++ = hex[c >> 4];
      *to++ = hex[c & 15];
    } else {
      *to++ = (char)c;
    }
  }
  *to++ = '"';
  out->length = (size_t)(to - out->text);
  return 1;
}

int proof_rows(sqlite3_stmt *stmt, ProofRows *out) {
  int columns = sqlite3_column_count(stmt);
  int rc;
  if (!put(out, "[", 1)) return SQLITE_NOMEM;
  while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
    if (out->rows++ && !put(out, ",", 1)) return SQLITE_NOMEM;
    if (!put(out, "{", 1)) return SQLITE_NOMEM;
    for (int i = 0; i < columns; i++) {
      const char *name = sqlite3_column_name(stmt, i);
      if (i && !put(out, ",", 1)) return SQLITE_NOMEM;
      if (!put_string(out, (const unsigned char *)name, strlen(name)) || !put(out, ":", 1))
        return SQLITE_NOMEM;
      char number[40];
      int ok = 1;
      switch (sqlite3_column_type(stmt, i)) {
        case SQLITE_INTEGER:
          ok = put(out, number, (size_t)snprintf(number, sizeof number, "%lld", sqlite3_column_int64(stmt, i)));
          break;
        case SQLITE_FLOAT: {
          double value = sqlite3_column_double(stmt, i);
          if (isfinite(value)) ok = put(out, number, (size_t)snprintf(number, sizeof number, "%.17g", value));
          else ok = put(out, "null", 4);
          break;
        }
        case SQLITE_TEXT: {
          const unsigned char *text = sqlite3_column_text(stmt, i);
          ok = put_string(out, text, (size_t)sqlite3_column_bytes(stmt, i));
          break;
        }
        // The store selects no blob into JavaScript: a new query that did would be found out.
        case SQLITE_BLOB:
          return SQLITE_MISMATCH;
        default:
          ok = put(out, "null", 4);
      }
      if (!ok) return SQLITE_NOMEM;
    }
    if (!put(out, "}", 1)) return SQLITE_NOMEM;
  }
  if (rc != SQLITE_DONE) return rc;
  if (!put(out, "]", 1)) return SQLITE_NOMEM;
  out->text[out->length] = 0;
  return SQLITE_OK;
}
