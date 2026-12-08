import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type DataConnection, type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import {
  captureDisplayStream,
  DisplayCaptureError,
  preferNativeVideoTrack,
  unlockSenderNativeResolution,
} from '../lib/displayCapture'
import { createPlaceholderStream } from '../lib/mediaPlaceholder'
import { peerOptions } from '../lib/peerConfig'

const getPeerOptions = () => peerOptions()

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
  startCamera: () => Promise<void>
  stopSharing: () => void
  endSession: () => void
}

type JoinPayload = { type: 'join' | 'request-media'; callToken?: string }

export function useHostSession(): HostSession {
  const [status, setStatus] = useState<HostStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [viewerCount, setViewerCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const placeholderRef = useRef<MediaStream | null>(null)
  const callsRef = useRef<Map<string, MediaConnection>>(new Map())
  const viewersRef = useRef<Map<string, DataConnection>>(new Map())
  const roomCodeRef = useRef<string | null>(null)
  const hostTokenRef = useRef<string | null>(null)
  const disposedRef = useRef(false)

  const syncViewerCount = useCallback(() => {
    setViewerCount(viewersRef.current.size)
  }, [])

  const ensurePlaceholder = useCallback(() => {
    if (!placeholderRef.current) {
      placeholderRef.current = createPlaceholderStream()
    }
    return placeholderRef.current
  }, [])

  const outboundStream = useCallback(() => {
    return streamRef.current ?? ensurePlaceholder()
  }, [ensurePlaceholder])

  const attachCallHandlers = useCallback(
    (call: MediaConnection) => {
      call.on('close', () => {
        callsRef.current.delete(call.peer)
      })
      call.on('error', () => {
        callsRef.current.delete(call.peer)
      })

      const unlock = () => {
        const senders = call.peerConnection?.getSenders?.() ?? []
        for (const sender of senders) {
          void unlockSenderNativeResolution(sender)
        }
      }
      unlock()
      call.peerConnection?.addEventListener?.('connectionstatechange', unlock)
    },
    [],
  )

  const pushMediaToViewer = useCallback(
    (viewerPeerId: string) => {
      const peer = peerRef.current
      if (!peer || peer.destroyed) return

      const existing = callsRef.current.get(viewerPeerId)
      existing?.close()

      const call = peer.call(viewerPeerId, outboundStream())
      callsRef.current.set(viewerPeerId, call)
      attachCallHandlers(call)
    },
    [attachCallHandlers, outboundStream],
  )

  const cleanupStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setLocalStream(null)
  }, [])

  const cleanupPeer = useCallback(() => {
    for (const call of callsRef.current.values()) call.close()
    callsRef.current.clear()
    for (const conn of viewersRef.current.values()) conn.close()
    viewersRef.current.clear()
    syncViewerCount()
    placeholderRef.current?.getTracks().forEach((track) => track.stop())
    placeholderRef.current = null
    peerRef.current?.destroy()
    peerRef.current = null
  }, [syncViewerCount])

  const endSession = useCallback(() => {
    disposedRef.current = true
    const code = roomCodeRef.current
    const hostToken = hostTokenRef.current
    if (code && hostToken) {
      void apiJson('/api/rooms', {
        method: 'DELETE',
        body: JSON.stringify({ code, hostToken }),
      })
    }
    cleanupStream()
    cleanupPeer()
    roomCodeRef.current = null
    hostTokenRef.current = null
    setRoomCode(null)
    setError(null)
    setStatus('idle')
  }, [cleanupPeer, cleanupStream])

  const stopSharing = useCallback(() => {
    cleanupStream()
    setStatus('ready')
    // Keep viewers connected with placeholder until host shares again.
    for (const viewerId of viewersRef.current.keys()) {
      pushMediaToViewer(viewerId)
    }
  }, [cleanupStream, pushMediaToViewer])

  const publishStream = useCallback(
    (stream: MediaStream) => {
      const videoTrack = stream.getVideoTracks()[0]
      videoTrack?.addEventListener('ended', () => {
        cleanupStream()
        setStatus((prev) => (prev === 'idle' ? prev : 'ready'))
        for (const viewerId of viewersRef.current.keys()) {
          pushMediaToViewer(viewerId)
        }
      })
      if (videoTrack) void preferNativeVideoTrack(videoTrack)

      streamRef.current = stream
      setLocalStream(stream)
      setStatus('sharing')

      // Re-call every viewer with the real screen/camera stream.
      for (const viewerId of viewersRef.current.keys()) {
        pushMediaToViewer(viewerId)
      }
      for (const conn of viewersRef.current.values()) {
        if (conn.open) conn.send({ type: 'share-started' })
      }
    },
    [cleanupStream, pushMediaToViewer],
  )

  const startSharing = useCallback(async () => {
    setError(null)
    try {
      const stream = await captureDisplayStream()
      publishStream(stream)
    } catch (err) {
      const message =
        err instanceof DisplayCaptureError
          ? err.message
          : 'Não foi possível capturar a tela. Tente Chrome ou Edge no computador.'
      setError(message)
    }
  }, [publishStream])

  const startCamera = useCallback(async () => {
    setError(null)
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Este navegador não permite usar a câmera.')
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: true,
      })
      publishStream(stream)
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Permissão de câmera negada. Permita o acesso e tente de novo.'
          : 'Não foi possível abrir a câmera neste navegador.'
      setError(message)
    }
  }, [publishStream])

  const acceptViewer = useCallback(
    async (conn: DataConnection, callToken: string) => {
      const room = roomCodeRef.current
      const hostToken = hostTokenRef.current
      if (!room || !hostToken || !callToken) {
        conn.close()
        return
      }

      const verified = await apiJson('/api/rooms/verify-call', {
        method: 'POST',
        body: JSON.stringify({ code: room, callToken, hostToken }),
      })

      if (!verified.ok) {
        conn.send({ type: 'join-rejected' })
        conn.close()
        return
      }

      viewersRef.current.set(conn.peer, conn)
      syncViewerCount()
      conn.send({ type: 'join-accepted' })
      pushMediaToViewer(conn.peer)
    },
    [pushMediaToViewer, syncViewerCount],
  )

  const start = useCallback(async () => {
    disposedRef.current = false
    setError(null)
    setStatus('connecting')
    ensurePlaceholder()

    const created = await apiJson<{
      code: string
      peerId: string
      hostToken: string
    }>('/api/rooms', {
      method: 'POST',
      body: '{}',
    })

    if (!created.ok) {
      const message = 'Não foi possível criar a sala. Tente de novo.'
      setError(message)
      setStatus('error')
      throw new Error(message)
    }

    const { code, peerId, hostToken } = created.data
    roomCodeRef.current = code
    hostTokenRef.current = hostToken
    setRoomCode(code)

    await new Promise<void>((resolve, reject) => {
      const peer = new Peer(peerId, getPeerOptions())
      peerRef.current = peer

      peer.on('open', () => {
        if (disposedRef.current) {
          peer.destroy()
          return
        }
        setStatus('ready')
        resolve()
      })

      peer.on('connection', (conn) => {
        conn.on('open', () => {
          // Wait for join payload from viewer.
        })

        conn.on('data', (raw) => {
          const data = raw as JoinPayload
          if (data?.type === 'join' && typeof data.callToken === 'string') {
            void acceptViewer(conn, data.callToken)
          }
          if (data?.type === 'request-media' && viewersRef.current.has(conn.peer)) {
            pushMediaToViewer(conn.peer)
          }
        })

        conn.on('close', () => {
          viewersRef.current.delete(conn.peer)
          const call = callsRef.current.get(conn.peer)
          call?.close()
          callsRef.current.delete(conn.peer)
          syncViewerCount()
        })

        conn.on('error', () => {
          viewersRef.current.delete(conn.peer)
          syncViewerCount()
        })
      })

      // Fallback if a viewer dials media before/without data-channel join.
      peer.on('call', (call) => {
        void (async () => {
          if (disposedRef.current) {
            call.close()
            return
          }

          if (!viewersRef.current.has(call.peer)) {
            const token =
              typeof (call.metadata as { callToken?: string } | undefined)?.callToken ===
              'string'
                ? (call.metadata as { callToken: string }).callToken
                : ''
            if (!token || !roomCodeRef.current || !hostTokenRef.current) {
              call.close()
              return
            }
            const verified = await apiJson('/api/rooms/verify-call', {
              method: 'POST',
              body: JSON.stringify({
                code: roomCodeRef.current,
                callToken: token,
                hostToken: hostTokenRef.current,
              }),
            })
            if (!verified.ok) {
              call.close()
              return
            }
            // Mark as known viewer without a data connection.
            viewersRef.current.set(call.peer, {
              peer: call.peer,
              open: true,
              close: () => undefined,
              send: () => undefined,
            } as unknown as DataConnection)
            syncViewerCount()
          }

          call.answer(outboundStream())
          callsRef.current.set(call.peer, call)
          attachCallHandlers(call)
        })()
      })

      peer.on('error', (err) => {
        if (disposedRef.current) return
        setError(
          err.type === 'peer-unavailable'
            ? 'Falha ao abrir a sala. Tente novamente.'
            : 'Falha ao abrir a sala. Verifique a conexão e tente novamente.',
        )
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
  }, [
    acceptViewer,
    attachCallHandlers,
    cleanupPeer,
    ensurePlaceholder,
    outboundStream,
    pushMediaToViewer,
    syncViewerCount,
  ])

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
    startCamera,
    stopSharing,
    endSession,
  }
}
