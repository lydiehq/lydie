#include <stddef.h>
#include <stdint.h>

// crates/plume-ffi of packages/plume-rs.
uint8_t *plume_call(const uint8_t *method, size_t method_len, const uint8_t *input, size_t input_len, size_t *out_len);
void plume_free(uint8_t *bytes, size_t len);
