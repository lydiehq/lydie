package co.lydie.core

import java.util.concurrent.ConcurrentHashMap

// What the core keeps secret. Its calls come on a thread of their own.
interface SecretStore {
    fun get(key: String): String?
    fun set(key: String, value: String)
    fun delete(key: String)
}

// For tests and measurements, which must not see this phone's account.
class MemorySecrets : SecretStore {
    private val values = ConcurrentHashMap<String, String>()
    override fun get(key: String) = values[key]
    override fun set(key: String, value: String) { values[key] = value }
    override fun delete(key: String) { values.remove(key) }
}
