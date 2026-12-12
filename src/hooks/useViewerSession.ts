import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type DataConnection, type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import { streamHasLiveVideo } from '../lib/liveVideo'
import { createPlaceholderStream } from '../lib/mediaPlaceholder'
import { resolvePeerOptions } from '../lib/peerConfig'
import {
  installDiscordCodecHooks,
  preferDiscordVideoCodecs,
} from '../lib/webrtcCodecs'

const POLL_MS = 4_000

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
    setStatus(live ? 'watching' : 'waiting')

    const refresh = () => {
      const next = streamHasLiveVideo(stream)
      hasLiveVideoRef.current = next
      setStatus(next ? 'watching' : 'waiting')
    }

    stream.addEventListener('addtrack', refresh)
    stream.getTracks().forEach((track) => {
      track.addEventListener('ended', refresh)
      track.addEventListener('mute', refresh)
      track.addEventListener('unmute', refresh)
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
        setStatus('waiting')
      }
      return null
    }
    if (joined.data.relayTicket) {
      sessionStorage.setItem(`lume-relay-${code}`, joined.data.relayTicket)
    }
    sessionRef.current = {
      peerId: joined.data.peerId,
      callToken: joined.data.callToken,
    }
    return joined.data
  }, [])

  const connectToHost = useCallback(
    (peer: Peer, hostPeerId: string, callToken: string) => {
      connRef.current?.close()
      callRef.current?.close()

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
          clearRetry()
          retryTimerRef.current = window.setTimeout(() => {
            if (disposedRef.current || !connRef.current?.open) return
            // Already receiving frames — don't force a re-call (causes flash).
            if (hasLiveVideoRef.current) return
            connRef.current.send({ type: 'request-media' })
          }, 2500)
        }
        if (data?.type === 'share-started') {
          // Host already pushed media; only nudge if we still have no live track.
          if (hasLiveVideoRef.current) {
            setStatus('watching')
            return
          }
          setStatus('waiting')
          if (conn.open) conn.send({ type: 'request-media' })
        }
      })

      conn.on('close', () => {
        if (disposedRef.current) return
        setStatus('waiting')
        clearRetry()
        retryTimerRef.current = window.setTimeout(() => {
          void (async () => {
            if (disposedRef.current || !peerRef.current || !roomCodeRef.current) {
              return
            }
            const fresh = await refreshCallToken(roomCodeRef.current)
            if (!fresh || disposedRef.current || !peerRef.current) return
            connectToHostRef.current(
              peerRef.current,
              fresh.peerId,
              fresh.callToken,
            )
          })()
        }, 2000)
      })

      conn.on('error', () => {
        if (disposedRef.current) return
        setError('A conexão com a sala caiu. Tentando de novo…')
      })
    },
    [clearRetry, refreshCallToken],
  )

  useEffect(() => {
    connectToHostRef.current = connectToHost
  }, [connectToHost])

  const startPolling = useCallback(() => {
    clearPoll()
    pollTimerRef.current = window.setInterval(() => {
      void (async () => {
        if (disposedRef.current || !roomCodeRef.current || !peerRef.current) return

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
          setStatus('waiting')
          return
        }

        const current = sessionRef.current
        const hostPeerId = presence.data.peerId
        const peerChanged = !current || current.peerId !== hostPeerId
        const needsReconnect =
          peerChanged || (!hasLiveVideoRef.current && !connRef.current?.open)

        if (!needsReconnect) return

        const fresh = await refreshCallToken(roomCodeRef.current)
        if (!fresh || disposedRef.current || !peerRef.current) return
        connectToHostRef.current(peerRef.current, fresh.peerId, fresh.callToken)
      })()
    }, POLL_MS)
  }, [clearPoll, refreshCallToken])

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
          // Keep retrying until the host heartbeats again.
          retryTimerRef.current = window.setTimeout(() => {
            if (!disposedRef.current && roomCodeRef.current) {
              void join(roomCodeRef.current)
            }
          }, 3000)
          return
        }
        const message = joinErrorMessage(joined.status, joined.error)
        setError(message)
        setStatus('error')
        throw new Error(message)
      }

      if (joined.data.relayTicket) {
        sessionStorage.setItem(`lume-relay-${code}`, joined.data.relayTicket)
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
          // Prefer VP8/VP9 before answering (Discord-style WebRTC path).
          installDiscordCodecHooks(call.peerConnection)
          preferDiscordVideoCodecs(call.peerConnection)
          call.answer(localPlaceholderRef.current)
          preferDiscordVideoCodecs(call.peerConnection)
          call.on('stream', (stream) => {
            if (disposedRef.current) return
            applyRemoteStream(stream)
            setError(null)
          })
        })

        peer.on('error', (err) => {
          if (disposedRef.current) return
          // Soft failures: keep the session alive so HTTPS relay can still play.
          if (
            err.type === 'peer-unavailable' ||
            err.type === 'network' ||
            err.type === 'server-error' ||
            err.type === 'socket-error' ||
            err.type === 'socket-closed'
          ) {
            setError('Conexão direta instável. Tentando rota alternativa…')
            setStatus('waiting')
            clearRetry()
            retryTimerRef.current = window.setTimeout(() => {
              void (async () => {
                if (disposedRef.current || !roomCodeRef.current) return
                const fresh = await refreshCallToken(roomCodeRef.current)
                if (!fresh || disposedRef.current || !peerRef.current) return
                connectToHostRef.current(
                  peerRef.current,
                  fresh.peerId,
                  fresh.callToken,
                )
              })()
            }, 2500)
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
      clearRetry,
      connectToHost,
      refreshCallToken,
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
