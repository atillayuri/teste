import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import { peerOptions } from '../lib/peerConfig'

export type HostStatus =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'sharing'
  | 'error'

type HostSession = {
  status: HostStatus
  roomCode: string | null
  viewerCount: number
  error: string | null
  localStream: MediaStream | null
  start: () => Promise<void>
  startSharing: () => Promise<void>
  stopSharing: () => void
  endSession: () => void
}

type CallMeta = { callToken?: string }

export function useHostSession(): HostSession {
  const [status, setStatus] = useState<HostStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [viewerCount, setViewerCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const callsRef = useRef<Map<string, MediaConnection>>(new Map())
  const roomCodeRef = useRef<string | null>(null)
  const disposedRef = useRef(false)

  const syncViewerCount = useCallback(() => {
    setViewerCount(callsRef.current.size)
  }, [])

  const cleanupStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setLocalStream(null)
  }, [])

  const cleanupPeer = useCallback(() => {
    for (const call of callsRef.current.values()) {
      call.close()
    }
    callsRef.current.clear()
    syncViewerCount()
    peerRef.current?.destroy()
    peerRef.current = null
  }, [syncViewerCount])

  const endSession = useCallback(() => {
    disposedRef.current = true
    const code = roomCodeRef.current
    if (code) {
      void apiJson('/api/rooms', {
        method: 'DELETE',
        body: JSON.stringify({ code }),
      })
    }
    cleanupStream()
    cleanupPeer()
    roomCodeRef.current = null
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanupPeer, cleanupStream])

  const stopSharing = useCallback(() => {
    cleanupStream()
    setStatus('ready')
  }, [cleanupStream])

  const startSharing = useCallback(async () => {
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: true,
      })

      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        cleanupStream()
        setStatus((prev) => (prev === 'idle' ? prev : 'ready'))
      })

      streamRef.current = stream
      setLocalStream(stream)
      setStatus('sharing')

      for (const call of callsRef.current.values()) {
        const senders = call.peerConnection?.getSenders?.() ?? []
        const videoTrack = stream.getVideoTracks()[0]
        const audioTrack = stream.getAudioTracks()[0]
        for (const sender of senders) {
          if (sender.track?.kind === 'video' && videoTrack) {
            void sender.replaceTrack(videoTrack)
          }
          if (sender.track?.kind === 'audio' && audioTrack) {
            void sender.replaceTrack(audioTrack)
          }
        }
      }
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Permissão de tela negada. Tente de novo e escolha a janela ou monitor.'
          : 'Não foi possível capturar a tela neste navegador.'
      setError(message)
    }
  }, [cleanupStream])

  const start = useCallback(async () => {
    disposedRef.current = false
    setError(null)
    setStatus('connecting')

    const created = await apiJson<{ code: string; peerId: string }>('/api/rooms', {
      method: 'POST',
      body: '{}',
    })

    if (!created.ok) {
      const message =
        created.status === 401
          ? 'Faça login no Cursor para criar uma sala.'
          : created.status === 403
            ? 'Este app precisa ser publicado como privado ou equipe.'
            : 'Não foi possível criar a sala.'
      setError(message)
      setStatus('error')
      throw new Error(message)
    }

    const { code, peerId } = created.data
    roomCodeRef.current = code
    setRoomCode(code)

    await new Promise<void>((resolve, reject) => {
      const peer = new Peer(peerId, peerOptions)
      peerRef.current = peer

      peer.on('open', () => {
        if (disposedRef.current) {
          peer.destroy()
          return
        }
        setStatus('ready')
        resolve()
      })

      peer.on('call', (call) => {
        void (async () => {
          if (disposedRef.current) {
            call.close()
            return
          }

          const meta = (call.metadata ?? {}) as CallMeta
          const callToken = typeof meta.callToken === 'string' ? meta.callToken : ''
          const room = roomCodeRef.current

          if (!room || !callToken) {
            call.close()
            return
          }

          const verified = await apiJson('/api/rooms/verify-call', {
            method: 'POST',
            body: JSON.stringify({ code: room, callToken }),
          })

          if (!verified.ok) {
            call.close()
            return
          }

          const existing = callsRef.current.get(call.peer)
          existing?.close()
          callsRef.current.set(call.peer, call)
          syncViewerCount()

          const stream = streamRef.current ?? new MediaStream()
          call.answer(stream)

          call.on('close', () => {
            callsRef.current.delete(call.peer)
            syncViewerCount()
          })

          call.on('error', () => {
            callsRef.current.delete(call.peer)
            syncViewerCount()
          })
        })()
      })

      peer.on('error', () => {
        if (disposedRef.current) return
        setError('Falha ao abrir a sala. Verifique a conexão e tente novamente.')
        setStatus('error')
        cleanupPeer()
        reject(new Error('peer_error'))
      })

      peer.on('disconnected', () => {
        if (!disposedRef.current && peerRef.current && !peerRef.current.destroyed) {
          peerRef.current.reconnect()
        }
      })
    })
  }, [cleanupPeer, syncViewerCount])

  useEffect(() => {
    return () => {
      disposedRef.current = true
      cleanupStream()
      cleanupPeer()
    }
  }, [cleanupPeer, cleanupStream])

  return {
    status,
    roomCode,
    viewerCount,
    error,
    localStream,
    start,
    startSharing,
    stopSharing,
    endSession,
  }
}
