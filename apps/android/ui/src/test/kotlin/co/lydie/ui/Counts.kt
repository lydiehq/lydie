@file:OptIn(InternalComposeTracingApi::class)

package co.lydie.ui

import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi

// What of this app is composed, by the marks the compiler leaves for tracing.
class Counts : CompositionTracer {
    val all = HashMap<String, Int>()
    override fun isTraceInProgress() = true
    override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
        if (info.startsWith("co.lydie.")) all.merge(info.substringBefore(" ").substringAfterLast("."), 1, Int::plus)
    }
    override fun traceEventEnd() = Unit
    fun take() = all.toSortedMap().toMap().also { all.clear() }
}

object NoCounts : CompositionTracer {
    override fun isTraceInProgress() = false
    override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) = Unit
    override fun traceEventEnd() = Unit
}
