package co.lydie.core

import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.Headers
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

internal sealed interface NetworkEvent {
    class Answered(val id: Int, val status: Int, val message: String, val headers: List<String>) : NetworkEvent
    class Chunk(val id: Int, val data: ByteArray) : NetworkEvent
    class End(val id: Int) : NetworkEvent
    class Failed(val id: Int, val message: String) : NetworkEvent
    class Opened(val id: Int) : NetworkEvent
    class Text(val id: Int, val text: String) : NetworkEvent
    class Bytes(val id: Int, val data: ByteArray) : NetworkEvent
    class Closed(val id: Int, val code: Int, val reason: String) : NetworkEvent
}

// `fetch` and `WebSocket`, on OkHttp. It keeps no cookies unless told to: the core sends its own token.
internal class Network(private val agent: String, private val answer: (NetworkEvent) -> Unit) {
    // A stream that never ends must not stand in the way of the other requests: OkHttp's own limit is five for a server.
    private val dispatcher = Dispatcher().apply {
        maxRequests = 64
        maxRequestsPerHost = 64
    }
    private val following = OkHttpClient.Builder()
        .dispatcher(dispatcher)
        .connectTimeout(90, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(90, TimeUnit.SECONDS)
        .build()
    private val staying = following.newBuilder().followRedirects(false).followSslRedirects(false).build()
    private val requests = ConcurrentHashMap<Int, Call>()
    private val sockets = ConcurrentHashMap<Int, WebSocket>()

    fun fetch(id: Int, method: String, url: String, headers: List<String>, body: ByteArray?, follows: Boolean) {
        val request = try {
            val all = Headers.Builder()
            for (at in 0 until headers.size - 1 step 2) all.addUnsafeNonAscii(headers[at], headers[at + 1])
            all["User-Agent"] = listOfNotNull(all["User-Agent"], agent).joinToString(" ")
            val sent = body ?: ByteArray(0).takeIf { method in NEED_A_BODY }
            Request.Builder().url(url).headers(all.build()).method(method, sent?.toRequestBody()).build()
        } catch (error: IllegalArgumentException) {
            return answer(NetworkEvent.Failed(id, "Not a request that can be sent: ${error.message}"))
        }
        // A request that carries the token is not sent on to another address.
        val stays = !follows || request.header("Authorization") != null
        val call = (if (stays) staying else following).newCall(request)
        requests[id] = call
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = fail(id, e)
            override fun onResponse(call: Call, response: Response) = response.use { read(id, it, stays) }
        })
    }

    private fun read(id: Int, response: Response, stays: Boolean) {
        if (stays && response.isRedirect) {
            if (requests.remove(id) != null) answer(NetworkEvent.Failed(id, "The server answered with another address"))
            return
        }
        if (!requests.containsKey(id)) return
        answer(NetworkEvent.Answered(id, response.code, response.message, response.headers.flatMap { (name, value) -> listOf(name, value) }))
        try {
            val source = response.body.source()
            val piece = ByteArray(PIECE)
            while (true) {
                val count = source.read(piece)
                if (count < 0) break
                if (!requests.containsKey(id)) return
                answer(NetworkEvent.Chunk(id, piece.copyOf(count)))
            }
            if (requests.remove(id) != null) answer(NetworkEvent.End(id))
        } catch (error: IOException) {
            fail(id, error)
        }
    }

    private fun fail(id: Int, error: IOException) {
        if (requests.remove(id) != null) answer(NetworkEvent.Failed(id, error.message ?: error.javaClass.simpleName))
    }

    fun cancelFetch(id: Int) {
        requests.remove(id)?.cancel()
    }

    fun openSocket(id: Int, url: String) {
        val request = try {
            Request.Builder().url(url).header("User-Agent", agent).build()
        } catch (_: IllegalArgumentException) {
            return answer(NetworkEvent.Closed(id, NO_WORD, "Not an address"))
        }
        // Held until it is known by its id: what it hears first must find it.
        synchronized(sockets) { sockets[id] = following.newWebSocket(request, Listener(id)) }
    }

    private inner class Listener(private val id: Int) : WebSocketListener() {
        private val isOpen get() = synchronized(sockets) { sockets.containsKey(id) }
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (isOpen) answer(NetworkEvent.Opened(id))
        }
        override fun onMessage(webSocket: WebSocket, text: String) {
            if (isOpen) answer(NetworkEvent.Text(id, text))
        }
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (isOpen) answer(NetworkEvent.Bytes(id, bytes.toByteArray()))
        }
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            close(webSocket, code, "")
            ended(id, code, reason)
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = ended(id, NO_WORD, t.message.orEmpty())
    }

    fun send(id: Int, message: Any?) {
        val socket = sockets[id] ?: return
        if (message is ByteArray) socket.send(message.toByteString()) else socket.send(message as String)
    }

    fun closeSocket(id: Int, code: Int, reason: String) {
        val socket = sockets[id] ?: return
        ended(id, code, reason)
        close(socket, code, reason)
    }

    // Codes that may not be sent, as 1005, end it without a word.
    private fun close(socket: WebSocket, code: Int, reason: String) {
        try {
            socket.close(code, reason)
        } catch (_: IllegalArgumentException) {
            socket.cancel()
        }
    }

    private fun ended(id: Int, code: Int, reason: String) {
        if (synchronized(sockets) { sockets.remove(id) } != null) answer(NetworkEvent.Closed(id, code, reason))
    }

    fun stop() {
        requests.clear()
        dispatcher.cancelAll()
        sockets.values.forEach { it.cancel() }
        sockets.clear()
        dispatcher.executorService.shutdown()
        following.connectionPool.evictAll()
    }

    private companion object {
        const val PIECE = 64 shl 10
        const val NO_WORD = 1006
        val NEED_A_BODY = setOf("POST", "PUT", "PATCH")
    }
}
