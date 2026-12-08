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

function joinErrorMessage(status: number, error: string): string {
  if (status === 401) return 'Faça login no Cursor para entrar na sala.'
  if (status === 403) return 'Somente pessoas com acesso ao app podem assistir.'
  if (status === 429) return 'Muitas tentativas de entrada. Aguarde um minuto e tente de novo.'
  if (error === 'room_not_found') return 'Sala não encontrada. Confira o código.'
  return 'Não foi possível entrar na sala.'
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
  const roomCodeRef = useRef<string | null>(null)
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
    roomCodeRef.current = null
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanup])

  const refreshCallToken = useCallback(async (code: string) => {
    const joined = await apiJson<{
      code: string
      peerId: string
      callToken: string
    }>('/api/rooms/join', {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
    if (!joined.ok) return null
    sessionRef.current = {
      peerId: joined.data.peerId,
      callToken: joined.data.callToken,
    }
    return joined.data
  }, [])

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
        // Token is one-time; mint a fresh one before retrying the call.
        retryTimerRef.current = window.setTimeout(() => {
          void (async () => {
            if (disposedRef.current || !peerRef.current || !roomCodeRef.current) return
            const fresh = await refreshCallToken(roomCodeRef.current)
            if (!fresh || disposedRef.current || !peerRef.current) return
            placeCall(peerRef.current, fresh.peerId, fresh.callToken)
          })()
        }, 2000)
      })

      call.on('error', () => {
        if (disposedRef.current) return
        setError('A conexão com a sala caiu. Tentando de novo…')
      })
    },
    [clearRetry, refreshCallToken],
  )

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
      }>('/api/rooms/join', {
        method: 'POST',
        body: JSON.stringify({ code }),
      })

      if (!joined.ok) {
        const message = joinErrorMessage(joined.status, joined.error)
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
