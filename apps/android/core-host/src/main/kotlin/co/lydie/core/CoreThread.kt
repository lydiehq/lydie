package co.lydie.core

import java.util.PriorityQueue
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

// The one thread the core's JavaScript runs on: what was posted and the timers, in the order they are due. Eight
// megabytes of stack, as on iOS, since deep JavaScript overflows the usual one.
class CoreThread {
    private class Work(val due: Long, val order: Long, val isTimer: Boolean, val run: () -> Unit)

    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private val waiting = PriorityQueue<Work> { a, b -> (a.due - b.due).compareTo(0).takeIf { it != 0 } ?: a.order.compareTo(b.order) }
    private var lastOrder = 0L
    private var hasEnded = false
    private val thread = Thread(null, ::loop, "Lydie core", 8L shl 20).apply {
        isDaemon = true
        start()
    }

    val isCurrent get() = Thread.currentThread() === thread

    // False when the thread has ended: `work` will not run, and whoever waits for it must be told.
    fun run(work: () -> Unit) = add(System.nanoTime(), isTimer = false, work)

    fun after(ms: Double, work: () -> Unit) = add(System.nanoTime() + (ms * 1_000_000).toLong(), isTimer = true, work)

    // From the thread itself. What was asked for before the end still runs; timers do not.
    fun end() = lock.withLock { hasEnded = true }

    private fun add(due: Long, isTimer: Boolean, work: () -> Unit): Boolean = lock.withLock {
        if (hasEnded) return false
        waiting += Work(due, ++lastOrder, isTimer, work)
        changed.signal()
        return true
    }

    private fun loop() {
        while (true) (next() ?: return).run()
    }

    private fun next(): Work? = lock.withLock {
        while (true) {
            if (hasEnded) waiting.removeAll { it.isTimer }
            val first = waiting.peek()
            if (first == null) {
                if (hasEnded) return null
                changed.await()
                continue
            }
            val left = first.due - System.nanoTime()
            if (left <= 0) return waiting.poll()
            changed.awaitNanos(left)
        }
        @Suppress("UNREACHABLE_CODE")
        null
    }
}
