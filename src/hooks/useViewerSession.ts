import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type DataConnection, type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import { streamHasLiveVideo } from '../lib/liveVideo'
import { createPlaceholderStream } from '../lib/mediaPlaceholder'
import { resolvePeerOptions } from '../lib/peerConfig'
import { writeSession } from '../lib/safeStorage'

const POLL_MS = 8_000
const MAX_BACKOFF_MS = 24_000

export type ViewerStatus =
  | 'idle'
  | 'connecting'
  | 'waiting'
  | 'watching'
  | 'error'

type ViewerSession = {
  status: ViewerStatus
  roomCode: string | null
  remoteStream: MediaStream | null
  error: string | null
  join: (code: string) => Promise<void>
  leave: () => void
}

function joinErrorMessage(_status: number, error: string): string {
  if (error === 'host_offline' || error === 'room_not_found') {
    return 'Anfitrião reconectando. Entrando de novo em instantes…'
  }
  if (error === 'rate_limited') {
    return 'Muitas tentativas. Aguarde um pouco e tente de novo.'
  }
  return 'Não foi possível entrar na sala.'
}

function backoffMs(attempt: number): number {
  return Math.min(MAX_BACKOFF_MS, 2_000 * Math.pow(1.7, Math.max(0, attempt)))
}

export function useViewerSession(): ViewerSession {
  const [status, setStatus] = useState<ViewerStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const callRef = useRef<MediaConnection | null>(null)
  const connRef = useRef<DataConnection | null>(null)
  const disposedRef = useRef(false)
  const retryTimerRef = useRef<number | null>(null)
  const pollTimerRef = useRef<number | null>(null)
  const roomCodeRef = useRef<string | null>(null)
  const sessionRef = useRef<{ peerId: string; callToken: string } | null>(null)
  const localPlaceholderRef = useRef<MediaStream | null>(null)
  const hasLiveVideoRef = useRef(false)
  const reconnectAttemptRef = useRef(0)
  const reconnectBusyRef = useRef(false)
  const connectToHostRef = useRef<
    (peer: Peer, hostPeerId: string, callToken: string) => void
  >(() => undefined)

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const cleanup = useCallback(() => {
    clearRetry()
    clearPoll()
    callRef.current?.close()
    callRef.current = null
    connRef.current?.close()
    connRef.current = null
    peerRef.current?.destroy()
    peerRef.current = null
    sessionRef.current = null
    hasLiveVideoRef.current = false
    reconnectAttemptRef.current = 0
    reconnectBusyRef.current = false
    localPlaceholderRef.current?.getTracks().forEach((t) => t.stop())
    localPlaceholderRef.current = null
    setRemoteStream(null)
  }, [clearPoll, clearRetry])

  const leave = useCallback(() => {
    disposedRef.current = true
    cleanup()
    roomCodeRef.current = null
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanup])

  const applyRemoteStream = useCallback((stream: MediaStream) => {
    setRemoteStream(stream)
    const live = streamHasLiveVideo(stream)
    hasLiveVideoRef.current = live
    if (live) {
      reconnectAttemptRef.current = 0
      setStatus('watching')
      setError(null)
    } else {
      setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
    }

    const refresh = () => {
      const next = streamHasLiveVideo(stream)
      hasLiveVideoRef.current = next
      // Ignore mute/unmute thrash — only promote to watching when live.
      if (next) {
        reconnectAttemptRef.current = 0
        setStatus('watching')
        setError(null)
      }
    }

    stream.addEventListener('addtrack', refresh)
    stream.getTracks().forEach((track) => {
      track.addEventListener('ended', refresh)
      track.addEventListener('unmute', refresh)
      // Do not bind mute — ICE failures spam mute and look like drop/reconnect.
    })
  }, [])

  const refreshCallToken = useCallback(async (code: string) => {
    const joined = await apiJson<{
      code: string
      peerId: string
      callToken: string
      relayTicket?: string
    }>('/api/rooms/join', {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
    if (!joined.ok) {
      if (joined.error === 'host_offline' || joined.error === 'room_not_found') {
        setError('Anfitrião reconectando. Entrando de novo em instantes…')
        setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
      }
      return null
    }
    if (joined.data.relayTicket) {
      writeSession(`lume-relay-${code}`, joined.data.relayTicket)
    }
    sessionRef.current = {
      peerId: joined.data.peerId,
      callToken: joined.data.callToken,
    }
    return joined.data
  }, [])

  const scheduleReconnect = useCallback(
    (reason: 'closed' | 'error' | 'poll') => {
      if (disposedRef.current || reconnectBusyRef.current) return
      clearRetry()
      const delay = backoffMs(reconnectAttemptRef.current)
      reconnectAttemptRef.current += 1
      retryTimerRef.current = window.setTimeout(() => {
        void (async () => {
          if (disposedRef.current || !peerRef.current || !roomCodeRef.current) {
            return
          }
          // Data channel still up and host id unchanged → leave it alone.
          // HTTPS relay covers video when WebRTC can't punch through.
          if (
            reason !== 'poll' &&
            connRef.current?.open &&
            sessionRef.current
          ) {
            return
          }
          if (reconnectBusyRef.current) return
          reconnectBusyRef.current = true
          try {
            const fresh = await refreshCallToken(roomCodeRef.current)
            if (!fresh || disposedRef.current || !peerRef.current) return
            connectToHostRef.current(
              peerRef.current,
              fresh.peerId,
              fresh.callToken,
            )
          } finally {
            reconnectBusyRef.current = false
          }
        })()
      }, delay)
    },
    [clearRetry, refreshCallToken],
  )

  const connectToHost = useCallback(
    (peer: Peer, hostPeerId: string, callToken: string) => {
      // Keep an open data channel to the same host — avoids reconnect loops.
      if (
        connRef.current?.open &&
        sessionRef.current?.peerId === hostPeerId &&
        sessionRef.current.callToken === callToken
      ) {
        return
      }

      const previousConn = connRef.current
      const previousCall = callRef.current
      connRef.current = null
      // Keep media call until the new data channel is accepted / new call arrives.
      previousConn?.close()

      if (!localPlaceholderRef.current) {
        localPlaceholderRef.current = createPlaceholderStream()
      }

      const conn = peer.connect(hostPeerId, {
        reliable: true,
      })
      connRef.current = conn

      const sendJoin = () => {
        if (!conn.open) return
        conn.send({ type: 'join', callToken })
      }
      conn.on('open', sendJoin)
      if (conn.open) sendJoin()

      conn.on('data', (raw) => {
        const data = raw as { type?: string }
        if (data?.type === 'join-rejected') {
          setError('Não foi possível entrar nesta sala.')
          setStatus('error')
        }
        if (data?.type === 'join-accepted') {
          reconnectAttemptRef.current = 0
          clearRetry()
          // Soft nudge only if no media call yet — do not tear down existing ICE.
          retryTimerRef.current = window.setTimeout(() => {
            if (disposedRef.current || !connRef.current?.open) return
            if (callRef.current?.open) return
            connRef.current.send({ type: 'request-media' })
          }, 3_000)
        }
        if (data?.type === 'share-started') {
          setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
          if (conn.open) conn.send({ type: 'request-media' })
        }
      })

      conn.on('close', () => {
        if (disposedRef.current) return
        if (connRef.current !== conn) return
        setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
        previousCall?.close()
        if (callRef.current === previousCall) callRef.current = null
        scheduleReconnect('closed')
      })

      conn.on('error', () => {
        if (disposedRef.current) return
        setError('Conexão direta instável — mantendo o fallback…')
      })
    },
    [clearRetry, scheduleReconnect],
  )

  useEffect(() => {
    connectToHostRef.current = connectToHost
  }, [connectToHost])

  const startPolling = useCallback(() => {
    clearPoll()
    pollTimerRef.current = window.setInterval(() => {
      void (async () => {
        if (disposedRef.current || !roomCodeRef.current || !peerRef.current) return
        if (reconnectBusyRef.current) return

        const presence = await apiJson<{
          code: string
          peerId: string | null
          hostOnline: boolean
        }>('/api/rooms/presence', {
          method: 'POST',
          body: JSON.stringify({ code: roomCodeRef.current }),
        })
        if (!presence.ok || disposedRef.current || !peerRef.current) return

        if (!presence.data.hostOnline || !presence.data.peerId) {
          setError('Anfitrião reconectando. Entrando de novo em instantes…')
          setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
          return
        }

        const current = sessionRef.current
        const hostPeerId = presence.data.peerId
        const peerChanged = !current || current.peerId !== hostPeerId

        // Only reconnect when the host peer id changed or the data channel died.
        // Missing WebRTC video alone is NOT a reason — JPEG relay covers that.
        if (!peerChanged && connRef.current?.open) {
          reconnectAttemptRef.current = 0
          return
        }

        if (!peerChanged && !connRef.current?.open) {
          scheduleReconnect('poll')
          return
        }

        reconnectBusyRef.current = true
        try {
          const fresh = await refreshCallToken(roomCodeRef.current)
          if (!fresh || disposedRef.current || !peerRef.current) return
          reconnectAttemptRef.current = 0
          connectToHostRef.current(
            peerRef.current,
            fresh.peerId,
            fresh.callToken,
          )
        } finally {
          reconnectBusyRef.current = false
        }
      })()
    }, POLL_MS)
  }, [clearPoll, refreshCallToken, scheduleReconnect])

  const join = useCallback(
    async (code: string) => {
      disposedRef.current = false
      setError(null)
      setStatus('connecting')
      roomCodeRef.current = code
      setRoomCode(code)
      cleanup()

      const joined = await apiJson<{
        code: string
        peerId: string
        callToken: string
        relayTicket?: string
      }>('/api/rooms/join', {
        method: 'POST',
        body: JSON.stringify({ code }),
      })

      if (!joined.ok) {
        if (joined.error === 'host_offline' || joined.error === 'room_not_found') {
          setError(joinErrorMessage(joined.status, joined.error))
          setStatus('waiting')
          retryTimerRef.current = window.setTimeout(() => {
            if (!disposedRef.current && roomCodeRef.current) {
              void join(roomCodeRef.current)
            }
          }, 4_000)
          return
        }
        const message = joinErrorMessage(joined.status, joined.error)
        setError(message)
        setStatus('error')
        throw new Error(message)
      }

      if (joined.data.relayTicket) {
        writeSession(`lume-relay-${code}`, joined.data.relayTicket)
      }
      sessionRef.current = {
        peerId: joined.data.peerId,
        callToken: joined.data.callToken,
      }

      const options = await resolvePeerOptions()
      await new Promise<void>((resolve, reject) => {
        const peer = new Peer(options)
        peerRef.current = peer

        peer.on('open', () => {
          if (disposedRef.current) {
            peer.destroy()
            return
          }
          setStatus('waiting')
          connectToHost(peer, joined.data.peerId, joined.data.callToken)
          startPolling()
          resolve()
        })

        peer.on('call', (call) => {
          callRef.current?.close()
          callRef.current = call
          if (!localPlaceholderRef.current) {
            localPlaceholderRef.current = createPlaceholderStream()
          }
          call.answer(localPlaceholderRef.current)
          call.on('stream', (stream) => {
            if (disposedRef.current) return
            applyRemoteStream(stream)
          })
        })

        peer.on('error', (err) => {
          if (disposedRef.current) return
          if (
            err.type === 'peer-unavailable' ||
            err.type === 'network' ||
            err.type === 'server-error' ||
            err.type === 'socket-error' ||
            err.type === 'socket-closed'
          ) {
            setError('Conexão direta instável — mantendo o fallback…')
            setStatus((prev) => (prev === 'watching' ? prev : 'waiting'))
            scheduleReconnect('error')
            resolve()
            return
          }
          const message = 'Não foi possível conectar à transmissão.'
          setError(message)
          setStatus('error')
          cleanup()
          reject(new Error(message))
        })
      })
    },
    [
      applyRemoteStream,
      cleanup,
      connectToHost,
      scheduleReconnect,
      startPolling,
    ],
  )

  useEffect(() => {
    return () => {
      disposedRef.current = true
      cleanup()
    }
  }, [cleanup])

  return {
    status,
    roomCode,
    remoteStream,
    error,
    join,
    leave,
  }
}
