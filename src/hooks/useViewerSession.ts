import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type DataConnection, type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import { createPlaceholderStream } from '../lib/mediaPlaceholder'
import { peerOptions } from '../lib/peerConfig'

const getPeerOptions = () => peerOptions()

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
  if (error === 'room_not_found') return 'Sala não encontrada. Confira o código.'
  return 'Não foi possível entrar na sala.'
}

function streamHasLiveVideo(stream: MediaStream | null): boolean {
  if (!stream) return false
  return stream.getVideoTracks().some((t) => {
    if (t.readyState !== 'live' || !t.enabled) return false
    const settings = t.getSettings?.() ?? {}
    // Ignore tiny placeholder canvas tracks (16x16).
    if ((settings.width ?? 0) <= 32 && (settings.height ?? 0) <= 32) return false
    return true
  })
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
  const roomCodeRef = useRef<string | null>(null)
  const sessionRef = useRef<{ peerId: string; callToken: string } | null>(null)
  const localPlaceholderRef = useRef<MediaStream | null>(null)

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
    connRef.current?.close()
    connRef.current = null
    peerRef.current?.destroy()
    peerRef.current = null
    sessionRef.current = null
    localPlaceholderRef.current?.getTracks().forEach((t) => t.stop())
    localPlaceholderRef.current = null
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

  const applyRemoteStream = useCallback((stream: MediaStream) => {
    setRemoteStream(stream)
    setStatus(streamHasLiveVideo(stream) ? 'watching' : 'waiting')

    const refresh = () => {
      setStatus(streamHasLiveVideo(stream) ? 'watching' : 'waiting')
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

  const connectToHost = useCallback(
    (peer: Peer, hostPeerId: string, callToken: string) => {
      connRef.current?.close()
      callRef.current?.close()

      if (!localPlaceholderRef.current) {
        localPlaceholderRef.current = createPlaceholderStream()
      }

      const conn = peer.connect(hostPeerId, {
        reliable: true,
        metadata: { callToken },
      })
      connRef.current = conn

      conn.on('open', () => {
        conn.send({ type: 'join', callToken })
      })

      conn.on('data', (raw) => {
        const data = raw as { type?: string }
        if (data?.type === 'join-rejected') {
          setError('Não foi possível entrar nesta sala.')
          setStatus('error')
        }
        if (data?.type === 'join-accepted') {
          // Ask host to push media again in case the first call was missed.
          clearRetry()
          retryTimerRef.current = window.setTimeout(() => {
            if (disposedRef.current || !connRef.current?.open) return
            connRef.current.send({ type: 'request-media' })
          }, 2500)
        }
        if (data?.type === 'share-started') {
          // Host will re-call; keep waiting UI until media arrives.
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
            if (disposedRef.current || !peerRef.current || !roomCodeRef.current) return
            const fresh = await refreshCallToken(roomCodeRef.current)
            if (!fresh || disposedRef.current || !peerRef.current) return
            connectToHost(peerRef.current, fresh.peerId, fresh.callToken)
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
        const peer = new Peer(getPeerOptions())
        peerRef.current = peer

        peer.on('open', () => {
          if (disposedRef.current) {
            peer.destroy()
            return
          }
          setStatus('waiting')
          connectToHost(peer, joined.data.peerId, joined.data.callToken)
          resolve()
        })

        // Host-initiated media call (preferred path).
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
            setError(null)
          })
        })

        peer.on('error', (err) => {
          if (disposedRef.current) return
          if (err.type === 'peer-unavailable') {
            setError('Anfitrião offline. Aguarde e tente de novo.')
            setStatus('waiting')
            clearRetry()
            retryTimerRef.current = window.setTimeout(() => {
              void (async () => {
                if (disposedRef.current || !roomCodeRef.current) return
                const fresh = await refreshCallToken(roomCodeRef.current)
                if (!fresh || disposedRef.current || !peerRef.current) return
                connectToHost(peerRef.current, fresh.peerId, fresh.callToken)
              })()
            }, 2500)
            return
          }
          setError('Não foi possível conectar à transmissão.')
          setStatus('error')
          cleanup()
          reject(new Error('peer_error'))
        })
      })
    },
    [
      applyRemoteStream,
      cleanup,
      clearRetry,
      connectToHost,
      refreshCallToken,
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
