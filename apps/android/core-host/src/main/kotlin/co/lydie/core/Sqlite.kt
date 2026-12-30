package co.lydie.core

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_CREATE
import androidx.sqlite.driver.bundled.SQLITE_OPEN_NOMUTEX
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READWRITE
import java.util.concurrent.Executors

class SqlFailure(message: String) : Exception(message)

// One connection with a thread of its own: statements run in the order they were asked for, and never on the thread
// that asked. PowerSync's extension is loaded into each.
internal class SqlConnection(name: String, private val extension: String) {
    private val queue = Executors.newSingleThreadExecutor { Thread(it, "Lydie database $name").apply { isDaemon = true } }
    private lateinit var db: SQLiteConnection
    private var isReadOnly = false
    private var counters: SQLiteStatement? = null
    private var totalChanges = 0L
    private val statements = object : LinkedHashMap<String, SQLiteStatement>() {
        override fun removeEldestEntry(eldest: Map.Entry<String, SQLiteStatement>): Boolean {
            if (size > KEPT) eldest.value.close()
            return size > KEPT
        }
    }

    fun open(path: String, readOnly: Boolean, done: (Throwable?) -> Unit) = queue.execute {
        done(runCatching {
            isReadOnly = readOnly
            val flags = if (readOnly) SQLITE_OPEN_READONLY else SQLITE_OPEN_READWRITE or SQLITE_OPEN_CREATE
            val driver = BundledSQLiteDriver().apply { addExtension(extension, "sqlite3_powersync_init") }
            db = plainly("open") { driver.open(path, flags or SQLITE_OPEN_NOMUTEX) }
        }.exceptionOrNull())
    }

    fun run(sql: String, sets: List<List<Any?>>, done: (Result<Json>) -> Unit) = queue.execute { done(runCatching { runNow(sql, sets) }) }

    fun close(done: () -> Unit) {
        queue.execute {
            statements.values.forEach { it.close() }
            statements.clear()
            counters?.close()
            if (::db.isInitialized) db.close()
            done()
        }
        queue.shutdown()
    }

    // `SqlAnswer` of js/host.ts.
    private fun runNow(sql: String, sets: List<List<Any?>>): Json = plainly(sql) {
        val statement = statements.getOrPut(sql) { db.prepare(sql) }
        val answer = StringBuilder()
        try {
            for (values in sets) {
                statement.reset()
                values.forEachIndexed { index, value -> statement.bind(index + 1, value) }
                answer.setLength(0)
                statement.writeRows(answer.append("{\"rows\":"))
            }
        } finally {
            statement.reset()
            statement.clearBindings()
        }
        if (answer.isEmpty()) answer.append("{\"rows\":[]")
        val before = totalChanges
        val lastId = if (isReadOnly) 0 else countChanges()
        Json(answer.append(",\"changes\":").append(totalChanges - before).append(",\"lastId\":").append(lastId).append('}').toString())
    }

    private fun countChanges(): Long {
        val asked = counters ?: db.prepare("SELECT total_changes(), last_insert_rowid()").also { counters = it }
        asked.step()
        totalChanges = asked.getLong(0)
        return asked.getLong(1).also { asked.reset() }
    }

    // As `sqlite3_errmsg` says it, which is what the core compares with; the driver puts its code before.
    private fun <T> plainly(what: String, run: () -> T): T = try {
        run()
    } catch (error: SqlFailure) {
        throw error
    } catch (error: Exception) {
        throw SqlFailure("${error.message.orEmpty().replace(CODE, "")} (${what.take(300)})")
    }

    private companion object {
        const val KEPT = 100
        val CODE = Regex("^Error code: \\d+(, message: )?")
    }
}

// A script has one kind of number: a whole one is an integer here.
private fun SQLiteStatement.bind(at: Int, value: Any?) = when (value) {
    null -> bindNull(at)
    is Boolean -> bindLong(at, if (value) 1 else 0)
    is Double -> value.toLong().let { if (it.toDouble() == value && it != Long.MAX_VALUE) bindLong(at, it) else bindDouble(at, value) }
    is String -> bindText(at, wellFormed(value))
    is ByteArray -> bindBlob(at, value)
    else -> error("No SQL value: ${value::class}")
}

private const val INTEGER = 1
private const val FLOAT = 2
private const val TEXT = 3
private const val BLOB = 4

private fun SQLiteStatement.writeRows(to: StringBuilder) {
    val names = List(getColumnCount()) { StringBuilder().apply { writeJson(getColumnName(it)) }.append(':').toString() }
    to.append('[')
    var isFirst = true
    while (step()) {
        if (!isFirst) to.append(',')
        isFirst = false
        to.append('{')
        names.forEachIndexed { index, name ->
            if (index > 0) to.append(',')
            to.append(name)
            when (getColumnType(index)) {
                INTEGER -> to.append(getLong(index))
                FLOAT -> getDouble(index).let { if (it.isFinite()) to.append(it) else to.append("null") }
                TEXT -> to.writeJson(getText(index))
                // The store selects no blob into JavaScript: a new query that did would be found out.
                BLOB -> throw SqlFailure("a blob was selected")
                else -> to.append("null")
            }
        }
        to.append('}')
    }
    to.append(']')
}

private fun StringBuilder.writeJson(text: String) {
    append('"')
    var from = 0
    for (index in text.indices) {
        val char = text[index]
        if (char >= ' ' && char != '"' && char != '\\') continue
        append(text, from, index)
        if (char < ' ') append("\\u00").append(HEX[char.code shr 4]).append(HEX[char.code and 15]) else append('\\').append(char)
        from = index + 1
    }
    append(text, from, text.length).append('"')
}

private const val HEX = "0123456789abcdef"
