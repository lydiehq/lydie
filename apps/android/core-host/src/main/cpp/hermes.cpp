// co.lydie.core.ScriptEngine over Hermes' own interface (JSI).
#include <hermes/hermes.h>
#include <jni.h>
#include <jsi/jsi.h>

#include <memory>
#include <string>
#include <vector>

namespace jsi = facebook::jsi;

namespace {

JavaVM *vm;
struct {
  jclass object, string, bytes, number, boolean, json, failure;
  jmethodID numberValue, booleanValue, doubleOf, booleanOf, called, toString;
  jclass doubleClass;
  jfieldID text;
} java;

// Java has thrown: it is left as it is until this is back in Java.
struct Thrown {};

JNIEnv *environment() {
  JNIEnv *env;
  vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6);
  return env;
}

// Local references made in it go with it.
class Frame {
 public:
  explicit Frame(JNIEnv *env) : env(env) {
    if (env->PushLocalFrame(32) != 0) throw Thrown();
  }
  ~Frame() { env->PopLocalFrame(nullptr); }

 private:
  JNIEnv *env;
};

class Bytes : public jsi::MutableBuffer {
 public:
  explicit Bytes(size_t size) : length(size), held(new uint8_t[size ? size : 1]) {}
  size_t size() const override { return length; }
  uint8_t *data() override { return held.get(); }

 private:
  size_t length;
  std::unique_ptr<uint8_t[]> held;
};

class Script : public jsi::Buffer {
 public:
  explicit Script(std::string bytes) : held(std::move(bytes)) {}
  size_t size() const override { return held.size(); }
  const uint8_t *data() const override { return reinterpret_cast<const uint8_t *>(held.data()); }

 private:
  std::string held;
};

std::u16string text(JNIEnv *env, jstring from) {
  std::u16string to(env->GetStringLength(from), u'\0');
  env->GetStringRegion(from, 0, static_cast<jsize>(to.size()), reinterpret_cast<jchar *>(to.data()));
  return to;
}

jstring text(JNIEnv *env, const std::u16string &from) {
  return env->NewString(reinterpret_cast<const jchar *>(from.data()), static_cast<jsize>(from.size()));
}

// Names of ours, which are plain.
std::string name(JNIEnv *env, jstring from) {
  std::u16string wide = text(env, from);
  return std::string(wide.begin(), wide.end());
}

class Engine {
 public:
  Engine(JNIEnv *env, jobject self)
      : self(env->NewGlobalRef(self)),
        runtime(facebook::hermes::makeHermesRuntime(hermes::vm::RuntimeConfig::Builder()
                                                        .withMicrotaskQueue(true)
                                                        // As the bytecode is made (hermes.ts), for a script that is source.
                                                        .withES6BlockScoping(true)
                                                        .withEnableAsyncGenerators(true)
                                                        .withMaxNumRegisters(512 * 1024)
                                                        .build())) {}

  void close(JNIEnv *env) {
    runtime.reset();
    env->DeleteGlobalRef(self);
  }

  jsi::Object target(const std::string &name) {
    return runtime->global().getPropertyAsObject(*runtime, name.c_str());
  }

  jobject toJava(JNIEnv *env, const jsi::Value &value) {
    jsi::Runtime &rt = *runtime;
    if (value.isNumber()) return env->CallStaticObjectMethod(java.doubleClass, java.doubleOf, value.getNumber());
    if (value.isBool()) return env->CallStaticObjectMethod(java.boolean, java.booleanOf, static_cast<jboolean>(value.getBool()));
    if (value.isString()) return text(env, value.getString(rt).utf16(rt));
    if (!value.isObject()) return nullptr;
    jsi::Object object = value.getObject(rt);
    if (object.isArray(rt)) {
      jsi::Array from = object.getArray(rt);
      auto count = static_cast<jsize>(from.size(rt));
      jobjectArray to = env->NewObjectArray(count, java.object, nullptr);
      for (jsize i = 0; i < count; i++) {
        jobject each = toJava(env, from.getValueAtIndex(rt, i));
        env->SetObjectArrayElement(to, i, each);
        env->DeleteLocalRef(each);
      }
      return to;
    }
    if (object.isArrayBuffer(rt)) {
      jsi::ArrayBuffer buffer = object.getArrayBuffer(rt);
      return bytes(env, buffer.data(rt), buffer.size(rt));
    }
    jsi::ArrayBuffer buffer = object.getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
    auto offset = static_cast<size_t>(object.getProperty(rt, "byteOffset").asNumber());
    return bytes(env, buffer.data(rt) + offset, static_cast<size_t>(object.getProperty(rt, "byteLength").asNumber()));
  }

  jsi::Value toScript(JNIEnv *env, jobject value) {
    jsi::Runtime &rt = *runtime;
    if (!value) return jsi::Value::null();
    if (env->IsInstanceOf(value, java.string)) return jsi::String::createFromUtf16(rt, text(env, static_cast<jstring>(value)));
    if (env->IsInstanceOf(value, java.number)) return jsi::Value(env->CallDoubleMethod(value, java.numberValue));
    if (env->IsInstanceOf(value, java.boolean)) return jsi::Value(env->CallBooleanMethod(value, java.booleanValue) == JNI_TRUE);
    if (env->IsInstanceOf(value, java.bytes)) {
      auto from = static_cast<jbyteArray>(value);
      auto to = std::make_shared<Bytes>(env->GetArrayLength(from));
      env->GetByteArrayRegion(from, 0, static_cast<jsize>(to->size()), reinterpret_cast<jbyte *>(to->data()));
      return jsi::ArrayBuffer(rt, std::move(to));
    }
    if (env->IsInstanceOf(value, java.json)) {
      auto held = static_cast<jstring>(env->GetObjectField(value, java.text));
      jsi::String json = jsi::String::createFromUtf16(rt, text(env, held));
      env->DeleteLocalRef(held);
      return target("JSON").getPropertyAsFunction(rt, "parse").call(rt, json);
    }
    env->ThrowNew(java.failure, "No value of a script");
    throw Thrown();
  }

  // Called by the script. What Java throws becomes an error the script can catch.
  jsi::Value called(jint function, const jsi::Value *values, size_t count) {
    JNIEnv *env = environment();
    Frame frame(env);
    jobjectArray arguments = env->NewObjectArray(static_cast<jsize>(count), java.object, nullptr);
    for (size_t i = 0; i < count; i++) {
      jobject each = toJava(env, values[i]);
      env->SetObjectArrayElement(arguments, static_cast<jsize>(i), each);
      env->DeleteLocalRef(each);
    }
    jobject answer = env->CallObjectMethod(self, java.called, function, arguments);
    if (jthrowable thrown = env->ExceptionOccurred()) {
      env->ExceptionClear();
      auto words = static_cast<jstring>(env->CallObjectMethod(thrown, java.toString));
      throw jsi::JSError(*runtime, jsi::String::createFromUtf16(*runtime, text(env, words)));
    }
    return toScript(env, answer);
  }

  const jobject self;
  std::unique_ptr<facebook::hermes::HermesRuntime> runtime;

 private:
  static jobject bytes(JNIEnv *env, const uint8_t *from, size_t size) {
    jbyteArray to = env->NewByteArray(static_cast<jsize>(size));
    env->SetByteArrayRegion(to, 0, static_cast<jsize>(size), reinterpret_cast<const jbyte *>(from));
    return to;
  }
};

// No C++ exception may leave: what the script threw is thrown in Java.
template <typename Run>
void guarded(JNIEnv *env, jlong engine, Run run) {
  Engine &of = *reinterpret_cast<Engine *>(engine);
  std::string message;
  try {
    Frame frame(env);
    jsi::Scope scope(*of.runtime);
    run(of, *of.runtime);
    return;
  } catch (const Thrown &) {
    return;
  } catch (const jsi::JSError &error) {
    message = error.getMessage() + "\n" + error.getStack();
  } catch (const std::exception &error) {
    message = error.what();
  }
  // `ThrowNew` would take UTF-8 for Java's own form of it.
  jsi::Runtime &rt = *of.runtime;
  jstring words = text(env, jsi::String::createFromUtf8(rt, message).utf16(rt));
  jmethodID made = env->GetMethodID(java.failure, "<init>", "(Ljava/lang/String;)V");
  env->Throw(static_cast<jthrowable>(env->NewObject(java.failure, made, words)));
}

}  // namespace

extern "C" {

JNIEXPORT jint JNI_OnLoad(JavaVM *given, void *) {
  vm = given;
  JNIEnv *env = environment();
  auto find = [env](const char *name) { return static_cast<jclass>(env->NewGlobalRef(env->FindClass(name))); };
  java.object = find("java/lang/Object");
  java.string = find("java/lang/String");
  java.bytes = find("[B");
  java.number = find("java/lang/Number");
  java.doubleClass = find("java/lang/Double");
  java.boolean = find("java/lang/Boolean");
  java.json = find("co/lydie/core/Json");
  java.failure = find("co/lydie/core/JavaScriptError");
  jclass hermes = env->FindClass("co/lydie/core/Hermes");
  java.numberValue = env->GetMethodID(java.number, "doubleValue", "()D");
  java.booleanValue = env->GetMethodID(java.boolean, "booleanValue", "()Z");
  java.doubleOf = env->GetStaticMethodID(java.doubleClass, "valueOf", "(D)Ljava/lang/Double;");
  java.booleanOf = env->GetStaticMethodID(java.boolean, "valueOf", "(Z)Ljava/lang/Boolean;");
  java.toString = env->GetMethodID(java.object, "toString", "()Ljava/lang/String;");
  java.text = env->GetFieldID(java.json, "text", "Ljava/lang/String;");
  java.called = env->GetMethodID(hermes, "called", "(I[Ljava/lang/Object;)Ljava/lang/Object;");
  return env->ExceptionCheck() ? JNI_ERR : JNI_VERSION_1_6;
}

JNIEXPORT jlong JNICALL Java_co_lydie_core_Hermes_create(JNIEnv *env, jobject self) {
  return reinterpret_cast<jlong>(new Engine(env, self));
}

JNIEXPORT void JNICALL Java_co_lydie_core_Hermes_close(JNIEnv *env, jobject, jlong engine) {
  auto *of = reinterpret_cast<Engine *>(engine);
  of->close(env);
  delete of;
}

JNIEXPORT void JNICALL Java_co_lydie_core_Hermes_evaluate(JNIEnv *env, jobject, jlong engine, jstring url, jbyteArray script) {
  guarded(env, engine, [&](Engine &, jsi::Runtime &rt) {
    std::string bytes(env->GetArrayLength(script), '\0');
    env->GetByteArrayRegion(script, 0, static_cast<jsize>(bytes.size()), reinterpret_cast<jbyte *>(bytes.data()));
    rt.evaluateJavaScript(std::make_shared<Script>(std::move(bytes)), name(env, url));
    rt.drainMicrotasks();
  });
}

JNIEXPORT jboolean JNICALL Java_co_lydie_core_Hermes_has(JNIEnv *env, jobject, jlong engine, jstring global) {
  jboolean has = JNI_FALSE;
  guarded(env, engine, [&](Engine &, jsi::Runtime &rt) {
    has = rt.global().getProperty(rt, name(env, global).c_str()).isObject();
  });
  return has;
}

JNIEXPORT void JNICALL Java_co_lydie_core_Hermes_set(JNIEnv *env, jobject, jlong engine, jstring global, jobject value) {
  guarded(env, engine, [&](Engine &of, jsi::Runtime &rt) {
    rt.global().setProperty(rt, name(env, global).c_str(), of.toScript(env, value));
  });
}

JNIEXPORT void JNICALL Java_co_lydie_core_Hermes_give(JNIEnv *env, jobject, jlong engine, jstring on, jstring as, jint function) {
  guarded(env, engine, [&](Engine &of, jsi::Runtime &rt) {
    std::string target = name(env, on), own = name(env, as);
    if (!rt.global().hasProperty(rt, target.c_str())) rt.global().setProperty(rt, target.c_str(), jsi::Object(rt));
    Engine *held = &of;
    of.target(target).setProperty(
        rt, own.c_str(),
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forUtf8(rt, own), 0,
            [held, function](jsi::Runtime &, const jsi::Value &, const jsi::Value *values, size_t count) {
              return held->called(function, values, count);
            }));
  });
}

JNIEXPORT jobject JNICALL Java_co_lydie_core_Hermes_call(
    JNIEnv *env, jobject, jlong engine, jstring on, jstring method, jobjectArray arguments) {
  // Global while it crosses out of `guarded`'s frame.
  jobject kept = nullptr;
  guarded(env, engine, [&](Engine &of, jsi::Runtime &rt) {
    std::vector<jsi::Value> values;
    for (jsize i = 0; i < env->GetArrayLength(arguments); i++) {
      jobject each = env->GetObjectArrayElement(arguments, i);
      values.push_back(of.toScript(env, each));
      env->DeleteLocalRef(each);
    }
    jsi::Object target = of.target(name(env, on));
    jsi::Value answer = target.getPropertyAsFunction(rt, name(env, method).c_str())
                            .callWithThis(rt, target, static_cast<const jsi::Value *>(values.data()), values.size());
    rt.drainMicrotasks();
    // A promise and any other object stays inside: only its own values cross.
    if (!answer.isObject() || answer.getObject(rt).isArray(rt)) kept = env->NewGlobalRef(of.toJava(env, answer));
  });
  jobject answer = kept ? env->NewLocalRef(kept) : nullptr;
  if (kept) env->DeleteGlobalRef(kept);
  return answer;
}
}
