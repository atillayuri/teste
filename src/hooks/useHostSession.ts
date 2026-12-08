import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type MediaConnection } from 'peerjs'
import { peerIdFromCode, createRoomCode } from '../lib/room'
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

export function useHostSession(): HostSession {
  const [status, setStatus] = useState<HostStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [viewerCount, setViewerCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const callsRef = useRef<Map<string, MediaConnection>>(new Map())
  const disposedRef = useRef(false)

  const syncViewerCount = useCallback(() => {
    setViewerCount(callsRef.current.size)
  }, [])

  const attachStreamToCall = useCallback((call: MediaConnection, stream: MediaStream) => {
    // Re-answer is not supported; replace tracks if already open by closing and relying on viewer reconnect.
    // For first answer, PeerJS answers with the stream.
    if (!call.open) {
      call.answer(stream)
    }
  }, [])

  const broadcastStream = useCallback(
    (stream: MediaStream) => {
      for (const call of callsRef.current.values()) {
        // If already answered, replace sender tracks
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
        if (senders.length === 0) {
          attachStreamToCall(call, stream)
        }
      }
    },
    [attachStreamToCall],
  )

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
    cleanupStream()
    cleanupPeer()
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanupPeer, cleanupStream])

  const stopSharing = useCallback(() => {
    cleanupStream()
    // Keep peer alive so viewers stay in room; send empty answer tracks by stopping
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

      // Answer pending/new calls and refresh existing
      for (const call of callsRef.current.values()) {
        if (!call.open) {
          call.answer(stream)
        } else {
          const senders = call.peerConnection?.getSenders?.() ?? []
          const videoTrack = stream.getVideoTracks()[0]
          const audioTrack = stream.getAudioTracks()[0]
          let hasVideoSender = false
          let hasAudioSender = false
          for (const sender of senders) {
            if (sender.track?.kind === 'video' || sender.track === null) {
              // try replace
            }
            if (sender.track?.kind === 'video') {
              hasVideoSender = true
              if (videoTrack) void sender.replaceTrack(videoTrack)
            }
            if (sender.track?.kind === 'audio') {
              hasAudioSender = true
              if (audioTrack) void sender.replaceTrack(audioTrack)
            }
          }
          if (!hasVideoSender && videoTrack) {
            void call.peerConnection?.addTrack?.(videoTrack, stream)
          }
          if (!hasAudioSender && audioTrack) {
            void call.peerConnection?.addTrack?.(audioTrack, stream)
          }
        }
      }

      broadcastStream(stream)
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Permissão de tela negada. Tente de novo e escolha a janela ou monitor.'
          : 'Não foi possível capturar a tela neste navegador.'
      setError(message)
    }
  }, [broadcastStream, cleanupStream])

  const start = useCallback(async () => {
    disposedRef.current = false
    setError(null)
    setStatus('connecting')

    const code = createRoomCode()
    const peerId = peerIdFromCode(code)

    await new Promise<void>((resolve, reject) => {
      const peer = new Peer(peerId, peerOptions)
      peerRef.current = peer

      const fail = (message: string) => {
        if (disposedRef.current) return
        setError(message)
        setStatus('error')
        cleanupPeer()
        reject(new Error(message))
      }

      peer.on('open', () => {
        if (disposedRef.current) {
          peer.destroy()
          return
        }
        setRoomCode(code)
        setStatus('ready')
        resolve()
      })

      peer.on('call', (call) => {
        if (disposedRef.current) {
          call.close()
          return
        }

        const existing = callsRef.current.get(call.peer)
        existing?.close()
        callsRef.current.set(call.peer, call)
        syncViewerCount()

        const stream = streamRef.current
        if (stream) {
          call.answer(stream)
        } else {
          // Answer with empty stream so the call stays open; viewer waits for share
          call.answer(new MediaStream())
        }

        call.on('close', () => {
          callsRef.current.delete(call.peer)
          syncViewerCount()
        })

        call.on('error', () => {
          callsRef.current.delete(call.peer)
          syncViewerCount()
        })
      })

      peer.on('error', (err) => {
        if (err.type === 'unavailable-id') {
          fail('Código de sala indisponível. Recarregue e tente outra vez.')
          return
        }
        fail('Falha ao abrir a sala. Verifique a conexão e tente novamente.')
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
