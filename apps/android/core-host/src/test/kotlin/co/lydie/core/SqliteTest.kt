package co.lydie.core

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import org.junit.Assert.assertTrue
import org.junit.Test

class SqliteTest {
    // Before 3.51.3 two connections to one file can corrupt it, and the core has four (README.md, "SQLite").
    @Test
    fun `the SQLite that is linked has the fix of the WAL-reset bug`() {
        val version = BundledSQLiteDriver().open(":memory:").use { db ->
            db.prepare("SELECT sqlite_version()").use { statement ->
                statement.step()
                statement.getText(0)
            }
        }
        val parts = version.split('.').map(String::toInt)
        assertTrue("SQLite $version", compareValuesBy(parts, listOf(3, 51, 3), { it[0] }, { it[1] }, { it[2] }) >= 0)
    }
}
