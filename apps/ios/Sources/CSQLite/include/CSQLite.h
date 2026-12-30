#pragma once
#include <stdint.h>
#include <stddef.h>
#include "sqlite3.h"

// What Swift cannot call: variadic functions and the "transient" destructor.
int proof_allow_extensions(sqlite3 *db);
int proof_bind_text(sqlite3_stmt *stmt, int at, const char *text, int length);
int proof_bind_blob(sqlite3_stmt *stmt, int at, const void *bytes, int length);

typedef struct {
  char *text;
  size_t length;
  size_t room;
  size_t rows;
} ProofRows;

// Runs the statement to its end and writes its rows as a JSON array of objects, null-terminated.
int proof_rows(sqlite3_stmt *stmt, ProofRows *out);
