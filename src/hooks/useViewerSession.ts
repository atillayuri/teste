import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type MediaConnection } from 'peerjs'
import { peerIdFromCode } from '../lib/room'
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
    setRemoteStream(null)
  }, [clearRetry])

  const leave = useCallback(() => {
    disposedRef.current = true
    cleanup()
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanup])

  const placeCall = useCallback((peer: Peer, hostId: string) => {
    callRef.current?.close()

    const call = peer.call(hostId, new MediaStream())
    callRef.current = call

    call.on('stream', (stream) => {
      if (disposedRef.current) return
      const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
      setRemoteStream(stream)
      setStatus(hasVideo ? 'watching' : 'waiting')

      const refresh = () => {
        const live = stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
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
      // Host may have refreshed share — retry shortly
      clearRetry()
      retryTimerRef.current = window.setTimeout(() => {
        if (!disposedRef.current && peerRef.current && !peerRef.current.destroyed) {
          placeCall(peerRef.current, hostId)
        }
      }, 1500)
    })

    call.on('error', () => {
      if (disposedRef.current) return
      setError('A conexão com a sala caiu. Tentando de novo…')
      clearRetry()
      retryTimerRef.current = window.setTimeout(() => {
        if (!disposedRef.current && peerRef.current && !peerRef.current.destroyed) {
          setError(null)
          placeCall(peerRef.current, hostId)
        }
      }, 2000)
    })
  }, [clearRetry])

  const join = useCallback(
    async (code: string) => {
      disposedRef.current = false
      setError(null)
      setStatus('connecting')
      setRoomCode(code)
      cleanup()

      const hostId = peerIdFromCode(code)

      await new Promise<void>((resolve, reject) => {
        const peer = new Peer(peerOptions)
        peerRef.current = peer

        peer.on('open', () => {
          if (disposedRef.current) {
            peer.destroy()
            return
          }
          setStatus('waiting')
          placeCall(peer, hostId)
          resolve()
        })

        peer.on('error', (err) => {
          if (disposedRef.current) return
          if (err.type === 'peer-unavailable') {
            setError('Sala não encontrada. Confira o código com quem está compartilhando.')
            setStatus('error')
            cleanup()
            reject(err)
            return
          }
          setError('Não foi possível entrar na sala. Tente novamente.')
          setStatus('error')
          cleanup()
          reject(err)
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
