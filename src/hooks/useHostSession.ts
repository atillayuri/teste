import { useCallback, useEffect, useRef, useState } from 'react'
import Peer, { type DataConnection, type MediaConnection } from 'peerjs'
import { apiJson } from '../lib/clientRoom'
import {
  captureDisplayStream,
  DisplayCaptureError,
  preferNativeVideoTrack,
} from '../lib/displayCapture'
import { startHostRelay } from '../lib/hostRelay'
import { createPlaceholderStream } from '../lib/mediaPlaceholder'
import { resolvePeerOptions } from '../lib/peerConfig'
import {
  installDiscordCodecHooks,
  preferDiscordVideoCodecs,
  replaceOutboundTracks,
  tuneScreenShareSender,
} from '../lib/webrtcCodecs'

const HEARTBEAT_MS = 12_000

export type HostStatus =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'sharing'
  | 'error'

export type RoomRosterMember = {
  id: string
  name: string
  role: 'host' | 'viewer'
  transmitting: boolean
}

type HostSession = {
  status: HostStatus
  roomCode: string | null
  viewerCount: number
  error: string | null
  localStream: MediaStream | null
  displayName: string
  members: RoomRosterMember[]
  transmitterName: string | null
  setDisplayName: (name: string) => void
  start: () => Promise<void>
  /** Take over an already-created room (e.g. public LUME claim). */
  adopt: (input: { code: string; hostToken: string }) => Promise<void>
  startSharing: () => Promise<void>
  startCamera: () => Promise<void>
  stopSharing: () => void
  endSession: () => void
}

type JoinPayload = { type: 'join' | 'request-media'; callToken?: string }

function readStoredDisplayName(): string {
  if (typeof window === 'undefined') return 'Anfitrião'
  try {
    const saved = window.localStorage.getItem('lume-display-name')
    const trimmed = (saved ?? '').trim().slice(0, 64)
    return trimmed || 'Anfitrião'
  } catch {
    return 'Anfitrião'
  }
}

export function useHostSession(): HostSession {
  const [status, setStatus] = useState<HostStatus>('idle')
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [viewerCount, setViewerCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [displayName, setDisplayNameState] = useState(readStoredDisplayName)
  const [members, setMembers] = useState<RoomRosterMember[]>([])
  const [transmitterName, setTransmitterName] = useState<string | null>(null)

  const peerRef = useRef<Peer | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const placeholderRef = useRef<MediaStream | null>(null)
  const callsRef = useRef<Map<string, MediaConnection>>(new Map())
  const viewersRef = useRef<Map<string, DataConnection>>(new Map())
  const roomCodeRef = useRef<string | null>(null)
  const hostTokenRef = useRef<string | null>(null)
  const disposedRef = useRef(false)
  const destroyingRef = useRef(false)
  const heartbeatTimerRef = useRef<number | null>(null)
  const rebuildTimerRef = useRef<number | null>(null)
  const peerIdRef = useRef<string | null>(null)
  const sharingRef = useRef(false)
  const displayNameRef = useRef(displayName)
  const openPeerRef = useRef<() => Promise<string>>(async () => '')
  const stopRelayRef = useRef<(() => void) | null>(null)

  const setDisplayName = useCallback((name: string) => {
    const next = name.trim().slice(0, 64) || 'Anfitrião'
    displayNameRef.current = next
    setDisplayNameState(next)
    try {
      window.localStorage.setItem('lume-display-name', next)
    } catch {
      // ignore quota / private mode
    }
  }, [])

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

  const clearHeartbeat = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current)
      heartbeatTimerRef.current = null
    }
  }, [])

  const sendHeartbeat = useCallback(async () => {
    const code = roomCodeRef.current
    const hostToken = hostTokenRef.current
    const peerId = peerIdRef.current
    if (!code || !hostToken || !peerId || disposedRef.current) return false
    const result = await apiJson<{
      ok?: boolean
      members?: RoomRosterMember[]
      transmitterName?: string | null
    }>('/api/rooms/heartbeat', {
      method: 'POST',
      body: JSON.stringify({
        code,
        hostToken,
        peerId,
        sharing: sharingRef.current,
        displayName: displayNameRef.current,
      }),
    })
    if (result.ok) {
      // Presence list is refreshed by a dedicated poll; heartbeat stays lean.
      return true
    }
    return false
  }, [])

  const startHeartbeat = useCallback(() => {
    clearHeartbeat()
    void sendHeartbeat()
    heartbeatTimerRef.current = window.setInterval(() => {
      void sendHeartbeat()
    }, HEARTBEAT_MS)
  }, [clearHeartbeat, sendHeartbeat])

  const attachCallHandlers = useCallback((call: MediaConnection) => {
    // Discord-style: VP8/VP9 first on video transceivers only.
    installDiscordCodecHooks(call.peerConnection)
    preferDiscordVideoCodecs(call.peerConnection)

    call.on('close', () => {
      callsRef.current.delete(call.peer)
    })
    call.on('error', () => {
      callsRef.current.delete(call.peer)
    })

    let tuned = false
    const unlock = () => {
      const pc = call.peerConnection
      if (!pc) return
      // Tune once when connected — repeated setParameters mid-stream can blank frames.
      if (pc.connectionState === 'connected' && tuned) return
      if (pc.connectionState === 'connected') tuned = true
      if (
        pc.connectionState !== 'connected' &&
        pc.connectionState !== 'connecting'
      ) {
        return
      }
      const senders = pc.getSenders?.() ?? []
      for (const sender of senders) {
        void tuneScreenShareSender(sender)
      }
    }
    unlock()
    call.peerConnection?.addEventListener?.('connectionstatechange', unlock)
  }, [])

  const pushMediaToViewer = useCallback(
    (viewerPeerId: string) => {
      const peer = peerRef.current
      if (!peer || peer.destroyed || !peer.open) return

      const stream = outboundStream()
      const existing = callsRef.current.get(viewerPeerId)
      const pc = existing?.peerConnection
      const state = pc?.connectionState
      // Reuse the live call: closing + re-calling makes the viewer flash black.
      if (
        existing &&
        pc &&
        (state === 'connected' || state === 'connecting')
      ) {
        void replaceOutboundTracks(pc, stream).then((ok) => {
          if (ok) return
          existing.close()
          callsRef.current.delete(viewerPeerId)
          const call = peer.call(viewerPeerId, stream)
          callsRef.current.set(viewerPeerId, call)
          attachCallHandlers(call)
        })
        return
      }

      existing?.close()
      const call = peer.call(viewerPeerId, stream)
      callsRef.current.set(viewerPeerId, call)
      attachCallHandlers(call)
    },
    [attachCallHandlers, outboundStream],
  )

  const cleanupStream = useCallback(() => {
    stopRelayRef.current?.()
    stopRelayRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setLocalStream(null)
  }, [])

  const cleanupPeerConnections = useCallback(() => {
    for (const call of callsRef.current.values()) call.close()
    callsRef.current.clear()
    for (const conn of viewersRef.current.values()) conn.close()
    viewersRef.current.clear()
    syncViewerCount()
  }, [syncViewerCount])

  const destroyPeer = useCallback(() => {
    destroyingRef.current = true
    clearHeartbeat()
    cleanupPeerConnections()
    const peer = peerRef.current
    peerRef.current = null
    peerIdRef.current = null
    peer?.destroy()
    destroyingRef.current = false
  }, [cleanupPeerConnections, clearHeartbeat])

  const cleanupPeer = useCallback(() => {
    if (rebuildTimerRef.current !== null) {
      window.clearTimeout(rebuildTimerRef.current)
      rebuildTimerRef.current = null
    }
    destroyPeer()
    placeholderRef.current?.getTracks().forEach((track) => track.stop())
    placeholderRef.current = null
  }, [destroyPeer])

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

  const scheduleRebuild = useCallback(() => {
    if (disposedRef.current || destroyingRef.current) return
    if (rebuildTimerRef.current !== null) return
    if (!roomCodeRef.current || !hostTokenRef.current) return
    rebuildTimerRef.current = window.setTimeout(() => {
      rebuildTimerRef.current = null
      if (disposedRef.current || !roomCodeRef.current) return
      void openPeerRef
        .current()
        .then(() => {
          if (disposedRef.current) return
          // Re-push media to any viewers that reconnect after signaling rebuild.
          for (const viewerId of viewersRef.current.keys()) {
            pushMediaToViewer(viewerId)
          }
        })
        .catch(() => {
          if (!disposedRef.current) scheduleRebuild()
        })
    }, 1200)
  }, [pushMediaToViewer])

  const openPeer = useCallback((): Promise<string> => {
    return (async () => {
      destroyPeer()
      const options = await resolvePeerOptions()
      return await new Promise<string>((resolve, reject) => {
      const peer = new Peer(options)
      peerRef.current = peer

      peer.on('connection', (conn) => {
        const handlePayload = (raw: unknown) => {
          const data = raw as JoinPayload
          if (data?.type === 'join' && typeof data.callToken === 'string') {
            void acceptViewer(conn, data.callToken)
          }
          if (
            data?.type === 'request-media' &&
            viewersRef.current.has(conn.peer)
          ) {
            pushMediaToViewer(conn.peer)
          }
        }

        conn.on('data', handlePayload)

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

      peer.on('call', (call) => {
        void (async () => {
          if (disposedRef.current) {
            call.close()
            return
          }

          if (!viewersRef.current.has(call.peer)) {
            call.close()
            return
          }

          call.answer(outboundStream())
          callsRef.current.set(call.peer, call)
          attachCallHandlers(call)
        })()
      })

      const onOpen = (id: string) => {
        peer.off('open', onOpen)
        peer.off('error', onError)
        if (disposedRef.current) {
          peer.destroy()
          reject(new Error('disposed'))
          return
        }
        peerIdRef.current = id
        // Publish id only after broker registration — prevents peer-id squatting.
        void sendHeartbeat().then((ok) => {
          if (!ok && !disposedRef.current) {
            reject(new Error('heartbeat_failed'))
            return
          }
          startHeartbeat()
          resolve(id)
        })
      }

      const onError = () => {
        peer.off('open', onOpen)
        peer.off('error', onError)
        if (disposedRef.current || destroyingRef.current) return
        reject(
          new Error(
            'Falha ao abrir a sala. Verifique a conexão e tente novamente.',
          ),
        )
      }

      peer.on('open', onOpen)
      peer.on('error', onError)

      peer.on('disconnected', () => {
        if (
          disposedRef.current ||
          destroyingRef.current ||
          peerRef.current !== peer ||
          peer.destroyed
        ) {
          return
        }
        try {
          peer.reconnect()
        } catch {
          scheduleRebuild()
        }
      })

      peer.on('close', () => {
        if (
          disposedRef.current ||
          destroyingRef.current ||
          peerRef.current !== peer
        ) {
          return
        }
        scheduleRebuild()
      })
      })
    })()
  }, [
    acceptViewer,
    attachCallHandlers,
    destroyPeer,
    outboundStream,
    pushMediaToViewer,
    scheduleRebuild,
    sendHeartbeat,
    startHeartbeat,
    syncViewerCount,
  ])

  useEffect(() => {
    openPeerRef.current = openPeer
  }, [openPeer])

  const endSession = useCallback(() => {
    disposedRef.current = true
    sharingRef.current = false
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
    setMembers([])
    setTransmitterName(null)
    setError(null)
    setStatus('idle')
  }, [cleanupPeer, cleanupStream])

  const refreshRoster = useCallback(async () => {
    const code = roomCodeRef.current
    if (!code || disposedRef.current) return
    const presence = await apiJson<{
      members?: RoomRosterMember[]
      transmitterName?: string | null
      sharing?: boolean
    }>('/api/rooms/presence', {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
    if (!presence.ok || disposedRef.current) return
    setMembers(presence.data.members ?? [])
    setTransmitterName(presence.data.transmitterName ?? null)
  }, [])

  const stopSharing = useCallback(() => {
    cleanupStream()
    sharingRef.current = false
    setStatus('ready')
    void sendHeartbeat()
    for (const viewerId of viewersRef.current.keys()) {
      pushMediaToViewer(viewerId)
    }
  }, [cleanupStream, pushMediaToViewer, sendHeartbeat])

  const publishStream = useCallback(
    (stream: MediaStream) => {
      const videoTrack = stream.getVideoTracks()[0]
      videoTrack?.addEventListener('ended', () => {
        cleanupStream()
        sharingRef.current = false
        setStatus((prev) => (prev === 'idle' ? prev : 'ready'))
        void sendHeartbeat()
        for (const viewerId of viewersRef.current.keys()) {
          pushMediaToViewer(viewerId)
        }
      })
      if (videoTrack) void preferNativeVideoTrack(videoTrack)

      streamRef.current = stream
      setLocalStream(stream)
      sharingRef.current = true
      setStatus('sharing')
      void sendHeartbeat()
      stopRelayRef.current?.()
      const code = roomCodeRef.current
      const hostToken = hostTokenRef.current
      if (code && hostToken) {
        stopRelayRef.current = startHostRelay({ stream, code, hostToken })
      }

      for (const viewerId of viewersRef.current.keys()) {
        pushMediaToViewer(viewerId)
      }
      for (const conn of viewersRef.current.values()) {
        if (conn.open) conn.send({ type: 'share-started' })
      }
    },
    [cleanupStream, pushMediaToViewer, sendHeartbeat],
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

  const openAsHost = useCallback(
    async (code: string, hostToken: string) => {
      roomCodeRef.current = code
      hostTokenRef.current = hostToken
      setRoomCode(code)
      try {
        await openPeer()
        if (disposedRef.current) return
        setStatus('ready')
      } catch {
        if (disposedRef.current) return
        const message =
          'Falha ao abrir a sala. Verifique a conexão e tente novamente.'
        setError(message)
        setStatus('error')
        cleanupPeer()
        throw new Error(message)
      }
    },
    [cleanupPeer, openPeer],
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
      const message =
        created.error === 'rate_limited'
          ? 'Muitas salas criadas. Aguarde um pouco e tente de novo.'
          : 'Não foi possível criar a sala. Tente de novo.'
      setError(message)
      setStatus('error')
      throw new Error(message)
    }

    await openAsHost(created.data.code, created.data.hostToken)
  }, [ensurePlaceholder, openAsHost])

  const adopt = useCallback(
    async (input: { code: string; hostToken: string }) => {
      disposedRef.current = false
      setError(null)
      setStatus('connecting')
      ensurePlaceholder()
      await openAsHost(input.code, input.hostToken)
    },
    [ensurePlaceholder, openAsHost],
  )

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return
      if (disposedRef.current || !roomCodeRef.current) return
      const peer = peerRef.current
      if (!peer || peer.destroyed) {
        scheduleRebuild()
        return
      }
      if (peer.disconnected) {
        try {
          peer.reconnect()
        } catch {
          scheduleRebuild()
        }
      }
      void sendHeartbeat()
      void refreshRoster()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [refreshRoster, scheduleRebuild, sendHeartbeat])

  useEffect(() => {
    if (!roomCode || status === 'idle' || status === 'error') return
    void refreshRoster()
    const timer = window.setInterval(() => {
      void refreshRoster()
    }, 4_000)
    return () => window.clearInterval(timer)
  }, [refreshRoster, roomCode, status])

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
    displayName,
    members,
    transmitterName,
    setDisplayName,
    start,
    adopt,
    startSharing,
    startCamera,
    stopSharing,
    endSession,
  }
}
