import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import { peerOptions } from '../lib/peerConfig'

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

export function useViewerSession(): ViewerSession {
  const [status, setStatus] = useState<ViewerStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const callRef = useRef<MediaConnection | null>(null)
  const disposedRef = useRef(false)
  const retryTimerRef = useRef<number | null>(null)
  const sessionRef = useRef<{ peerId: string; callToken: string } | null>(null)

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const cleanup = useCallback(() => {
    clearRetry()
    callRef.current?.close()
    callRef.current = null
    peerRef.current?.destroy()
    peerRef.current = null
    sessionRef.current = null
    setRemoteStream(null)
  }, [clearRetry])

  const leave = useCallback(() => {
    disposedRef.current = true
    cleanup()
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanup])

  const placeCall = useCallback(
    (peer: Peer, hostPeerId: string, callToken: string) => {
      callRef.current?.close()

      const call = peer.call(hostPeerId, new MediaStream(), {
        metadata: { callToken },
      })
      callRef.current = call

      call.on('stream', (stream) => {
        if (disposedRef.current) return
        const hasVideo = stream
          .getVideoTracks()
          .some((t) => t.readyState === 'live' && t.enabled)
        setRemoteStream(stream)
        setStatus(hasVideo ? 'watching' : 'waiting')

        const refresh = () => {
          const live = stream
            .getVideoTracks()
            .some((t) => t.readyState === 'live' && t.enabled)
          setStatus(live ? 'watching' : 'waiting')
        }
        stream.getVideoTracks().forEach((track) => {
          track.addEventListener('ended', refresh)
          track.addEventListener('mute', () => setStatus('waiting'))
          track.addEventListener('unmute', refresh)
        })
      })

      call.on('close', () => {
        if (disposedRef.current) return
        setRemoteStream(null)
        setStatus('waiting')
        clearRetry()
        retryTimerRef.current = window.setTimeout(() => {
          if (!disposedRef.current && peerRef.current && sessionRef.current) {
            placeCall(
              peerRef.current,
              sessionRef.current.peerId,
              sessionRef.current.callToken,
            )
          }
        }, 2000)
      })

      call.on('error', () => {
        if (disposedRef.current) return
        setError('A conexão com a sala caiu. Tentando de novo…')
      })
    },
    [clearRetry],
  )

  const join = useCallback(
    async (code: string) => {
      disposedRef.current = false
      setError(null)
      setStatus('connecting')
      setRoomCode(code)
      cleanup()

      const joined = await apiJson<{
        code: string
        peerId: string
        callToken: string
      }>('/api/rooms/join', {
        method: 'POST',
        body: JSON.stringify({ code }),
      })

      if (!joined.ok) {
        const message =
          joined.status === 401
            ? 'Faça login no Cursor para entrar na sala.'
            : joined.status === 403
              ? 'Somente pessoas com acesso ao app podem assistir.'
              : joined.error === 'room_not_found'
                ? 'Sala não encontrada. Confira o código.'
                : 'Não foi possível entrar na sala.'
        setError(message)
        setStatus('error')
        throw new Error(message)
      }

      sessionRef.current = {
        peerId: joined.data.peerId,
        callToken: joined.data.callToken,
      }

      await new Promise<void>((resolve, reject) => {
        const peer = new Peer(peerOptions)
        peerRef.current = peer

        peer.on('open', () => {
          if (disposedRef.current) {
            peer.destroy()
            return
          }
          setStatus('waiting')
          placeCall(peer, joined.data.peerId, joined.data.callToken)
          resolve()
        })

        peer.on('error', () => {
          if (disposedRef.current) return
          setError('Não foi possível conectar à transmissão.')
          setStatus('error')
          cleanup()
          reject(new Error('peer_error'))
        })
      })
    },
    [cleanup, placeCall],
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
