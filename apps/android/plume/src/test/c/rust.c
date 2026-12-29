// `plume_call` (packages/plume-rs/crates/plume-ffi) for RustHost.kt.
#include <jni.h>
#include <stdint.h>
#include <stdlib.h>

uint8_t *plume_call(const uint8_t *method, size_t method_len, const uint8_t *input, size_t input_len, size_t *out_len);
void plume_free(uint8_t *bytes, size_t len);

JNIEXPORT jbyteArray JNICALL Java_co_lydie_plume_RustHost_ask(JNIEnv *env, jobject self, jbyteArray method, jbyteArray input) {
  jsize lengths[2] = {(*env)->GetArrayLength(env, method), (*env)->GetArrayLength(env, input)};
  uint8_t *bytes = malloc((size_t)lengths[0] + (size_t)lengths[1] + 1);
  (*env)->GetByteArrayRegion(env, method, 0, lengths[0], (jbyte *)bytes);
  (*env)->GetByteArrayRegion(env, input, 0, lengths[1], (jbyte *)bytes + lengths[0]);
  size_t length;
  uint8_t *out = plume_call(bytes, (size_t)lengths[0], bytes + lengths[0], (size_t)lengths[1], &length);
  free(bytes);
  jbyteArray answer = (*env)->NewByteArray(env, (jsize)length);
  if (answer) (*env)->SetByteArrayRegion(env, answer, 0, (jsize)length, (const jbyte *)out);
  plume_free(out, length);
  return answer;
}
