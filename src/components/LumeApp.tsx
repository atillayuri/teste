'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import type { FormEvent, RefObject } from 'react'
import { useHostSession } from '../hooks/useHostSession'
import { useViewerSession } from '../hooks/useViewerSession'
import {
  apiJson,
  inviteUrl,
  normalizeRoomCode,
  readSalaFromUrl,
} from '../lib/clientRoom'
import { getCaptureSupport, type CaptureSupport } from '../lib/displayCapture'
import {
  streamHasLiveVideo,
  videoElementHasPicture,
} from '../lib/liveVideo'
import { startRelayPlayer } from '../lib/relayPlayer'

function canPlayWebmRelay(): boolean {
  if (typeof MediaSource === 'undefined') return false
  return (
    MediaSource.isTypeSupported('video/webm;codecs=vp8,opus') ||
    MediaSource.isTypeSupported('video/webm;codecs=vp8') ||
    MediaSource.isTypeSupported('video/webm')
  )
}
import ThemeToggle from './ThemeToggle'

type Mode = 'home' | 'host' | 'viewer'

type Me = {
  name: string
  email: string
  simulated?: boolean
  visibility: string
  anonymous?: boolean
}

function BrandMark() {
  return (
    <a className="brand-mark" href="/" aria-label="Lume">
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="#0F3D3E" />
        <path
          d="M14 40c8-16 28-16 36 0"
          stroke="#F0C75E"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <circle cx="32" cy="24" r="7" fill="#F0C75E" />
      </svg>
      <span className="brand-word">Lume</span>
    </a>
  )
}

type VideoEl = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void
  webkitExitFullscreen?: () => void
  webkitDisplayingFullscreen?: boolean
}

function useFullscreen(
  targetRef: RefObject<HTMLElement | null>,
  videoRef?: RefObject<HTMLVideoElement | null>,
) {
  const [isFullscreen, setIsFullscreen] = useState(false)
  const cssFallbackRef = useRef(false)

  useEffect(() => {
    const sync = () => {
      const el = targetRef.current
      const video = videoRef?.current as VideoEl | null | undefined
      const native =
        document.fullscreenElement === el ||
        // Safari / older WebKit
        (document as Document & { webkitFullscreenElement?: Element })
          .webkitFullscreenElement === el ||
        video?.webkitDisplayingFullscreen === true
      setIsFullscreen(native || cssFallbackRef.current)
    }
    document.addEventListener('fullscreenchange', sync)
    document.addEventListener('webkitfullscreenchange', sync as EventListener)
    const video = videoRef?.current
    video?.addEventListener('webkitbeginfullscreen', sync)
    video?.addEventListener('webkitendfullscreen', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      document.removeEventListener('webkitfullscreenchange', sync as EventListener)
      video?.removeEventListener('webkitbeginfullscreen', sync)
      video?.removeEventListener('webkitendfullscreen', sync)
    }
  }, [targetRef, videoRef])

  const toggleFullscreen = async () => {
    const el = targetRef.current
    const video = videoRef?.current as VideoEl | null | undefined
    if (!el) return

    const doc = document as Document & {
      webkitFullscreenElement?: Element
      webkitExitFullscreen?: () => Promise<void> | void
    }
    const nativeActive =
      document.fullscreenElement === el || doc.webkitFullscreenElement === el

    try {
      if (nativeActive || cssFallbackRef.current || video?.webkitDisplayingFullscreen) {
        if (document.fullscreenElement) {
          await document.exitFullscreen()
        } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen()
        } else if (video?.webkitDisplayingFullscreen && video.webkitExitFullscreen) {
          video.webkitExitFullscreen()
        }
        cssFallbackRef.current = false
        el.classList.remove('is-css-fullscreen')
        document.documentElement.classList.remove('lume-fs-lock')
        setIsFullscreen(false)
        return
      }

      const req =
        el.requestFullscreen?.bind(el) ||
        (
          el as HTMLElement & {
            webkitRequestFullscreen?: () => Promise<void> | void
          }
        ).webkitRequestFullscreen?.bind(el)

      if (req) {
        try {
          await req()
          setIsFullscreen(true)
          return
        } catch {
          // Fall through to iOS video fullscreen / CSS fallback.
        }
      }

      if (video?.webkitEnterFullscreen) {
        try {
          video.webkitEnterFullscreen()
          setIsFullscreen(true)
          return
        } catch {
          // Fall through to CSS fallback for installed PWAs.
        }
      }

      cssFallbackRef.current = true
      el.classList.add('is-css-fullscreen')
      document.documentElement.classList.add('lume-fs-lock')
      setIsFullscreen(true)
    } catch {
      cssFallbackRef.current = true
      el.classList.add('is-css-fullscreen')
      document.documentElement.classList.add('lume-fs-lock')
      setIsFullscreen(true)
    }
  }

  useEffect(() => {
    return () => {
      document.documentElement.classList.remove('lume-fs-lock')
    }
  }, [])

  return { isFullscreen, toggleFullscreen }
}

function VideoSurface({
  stream,
  muted,
  volume = 1,
  emptyTitle,
  emptyHint,
  videoRef,
  frameRef,
  onToggleFullscreen,
  isFullscreen,
  relayRoom,
}: {
  stream: MediaStream | null
  muted?: boolean
  volume?: number
  emptyTitle: string
  emptyHint: string
  videoRef?: RefObject<HTMLVideoElement | null>
  frameRef?: RefObject<HTMLDivElement | null>
  onToggleFullscreen?: () => void
  isFullscreen?: boolean
  relayRoom?: string | null
}) {
  const localRef = useRef<HTMLVideoElement>(null)
  const localFrameRef = useRef<HTMLDivElement>(null)
  const ref = videoRef ?? localRef
  const shellRef = frameRef ?? localFrameRef
  const [hasPicture, setHasPicture] = useState(false)
  const [relayOn, setRelayOn] = useState(false)
  const sawPictureRef = useRef(false)
  const relayCapable = Boolean(relayRoom) && canPlayWebmRelay()

  useEffect(() => {
    sawPictureRef.current = false
    setRelayOn(false)
  }, [stream, relayRoom])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (relayOn) return
    el.srcObject = stream
    el.volume = Math.min(1, Math.max(0, volume))
    el.muted = muted === true || volume === 0
    if (stream) {
      void el.play().catch(() => undefined)
    }
  }, [stream, ref, relayOn])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.volume = Math.min(1, Math.max(0, volume))
    el.muted = muted === true || volume === 0
    if (!(muted === true || volume === 0)) {
      void el.play().catch(() => undefined)
    }
  }, [muted, volume, ref])

  useEffect(() => {
    const el = ref.current
    if (!el) {
      setHasPicture(false)
      return
    }

    const refresh = () => {
      const painted = videoElementHasPicture(el)
      if (painted) sawPictureRef.current = true
      // Host preview (no relay): accept live local tracks even before videoWidth
      // settles — critical on mobile Safari/Chrome.
      if (!relayRoom && streamHasLiveVideo(stream) && el.srcObject) {
        setHasPicture(true)
        return
      }
      setHasPicture(painted)
    }
    refresh()
    el.addEventListener('loadedmetadata', refresh)
    el.addEventListener('loadeddata', refresh)
    el.addEventListener('resize', refresh)
    el.addEventListener('playing', refresh)
    el.addEventListener('timeupdate', refresh)
    const timer = window.setInterval(refresh, 700)
    return () => {
      el.removeEventListener('loadedmetadata', refresh)
      el.removeEventListener('loadeddata', refresh)
      el.removeEventListener('resize', refresh)
      el.removeEventListener('playing', refresh)
      el.removeEventListener('timeupdate', refresh)
      window.clearInterval(timer)
    }
  }, [stream, ref, relayOn, relayRoom])

  useEffect(() => {
    if (!relayCapable) {
      setRelayOn(false)
      return
    }
    const started = Date.now()
    let noPictureMs = 0
    const timer = window.setInterval(() => {
      const el = ref.current
      if (videoElementHasPicture(el) && el?.srcObject && !el.src) {
        sawPictureRef.current = true
        noPictureMs = 0
        setRelayOn(false)
        return
      }
      noPictureMs += 350
      // Wait longer on mobile — early MSE takeover clears WebRTC and breaks Safari.
      // Only engage relay if we never saw painted frames (VPN black track).
      if (
        Date.now() - started > 6000 &&
        noPictureMs >= 4000 &&
        !sawPictureRef.current &&
        !videoElementHasPicture(el)
      ) {
        setRelayOn(true)
      }
    }, 350)
    return () => window.clearInterval(timer)
  }, [relayCapable, stream, ref])

  useEffect(() => {
    const el = ref.current
    if (!relayOn || !relayCapable || !relayRoom || !el) return
    if (videoElementHasPicture(el) && el.srcObject && !el.src) return
    return startRelayPlayer(el, relayRoom, () => true)
  }, [relayOn, relayCapable, relayRoom, ref, stream])

  return (
    <div
      className={`video-frame ${isFullscreen ? 'is-fullscreen' : ''}`}
      ref={shellRef}
    >
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted === true || volume === 0}
      />
      {!hasPicture && (
        <div className="video-empty">
          <strong>{emptyTitle}</strong>
          <span>{emptyHint}</span>
        </div>
      )}
      {onToggleFullscreen && (
        <button
          className="btn btn-secondary video-fullscreen-btn"
          type="button"
          onClick={() => void onToggleFullscreen()}
          title={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
        >
          {isFullscreen ? 'Sair' : 'Tela cheia'}
        </button>
      )}
    </div>
  )
}

function MediaControls({
  volume,
  muted,
  disabled,
  hasStreamAudio,
  audioHint,
  onVolumeChange,
  onToggleMute,
}: {
  volume: number
  muted: boolean
  disabled?: boolean
  hasStreamAudio?: boolean
  audioHint?: string
  onVolumeChange: (value: number) => void
  onToggleMute: () => void
}) {
  const silent = muted || volume === 0

  return (
    <div className="media-bar" aria-label="Controles da transmissão">
      <button
        className={`btn ${silent ? 'btn-primary' : 'btn-secondary'} audio-mute-btn`}
        type="button"
        onClick={onToggleMute}
        disabled={disabled}
        aria-pressed={silent}
        title={silent ? 'Ativar áudio' : 'Silenciar'}
      >
        {silent ? 'Ativar áudio' : 'Silenciar'}
      </button>
      <label className="audio-slider">
        <span>Volume</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={silent ? 0 : Math.round(volume * 100)}
          disabled={disabled}
          onChange={(event) => onVolumeChange(Number(event.target.value) / 100)}
          aria-label="Ajustar volume da transmissão"
        />
        <strong>{silent ? 0 : Math.round(volume * 100)}%</strong>
      </label>
      {hasStreamAudio === false && audioHint && (
        <span className="audio-hint">{audioHint}</span>
      )}
    </div>
  )
}

function useMediaMonitor(defaultMuted = true) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(defaultMuted)
  const lastVolume = useRef(1)
  const { isFullscreen, toggleFullscreen } = useFullscreen(frameRef, videoRef)

  const onVolumeChange = (value: number) => {
    setVolume(value)
    if (value > 0) {
      lastVolume.current = value
      setMuted(false)
      void videoRef.current?.play().catch(() => undefined)
    } else {
      setMuted(true)
    }
  }

  const onToggleMute = () => {
    if (muted || volume === 0) {
      const restored = lastVolume.current > 0 ? lastVolume.current : 1
      setVolume(restored)
      setMuted(false)
      void videoRef.current?.play().catch(() => undefined)
    } else {
      lastVolume.current = volume
      setMuted(true)
    }
  }

  return {
    videoRef,
    frameRef,
    volume,
    muted,
    isFullscreen,
    onVolumeChange,
    onToggleMute,
    toggleFullscreen,
  }
}

type RosterMember = {
  id: string
  name: string
  role: 'host' | 'viewer'
  transmitting: boolean
}

function RoomRoster({
  members,
  transmitterName,
  sharing,
}: {
  members: RosterMember[]
  transmitterName: string | null
  sharing: boolean
}) {
  return (
    <aside className="room-roster" aria-label="Pessoas na sala">
      <header className="room-roster-head">
        <strong>Na sala</strong>
        <span>{members.length}</span>
      </header>
      <p className="room-roster-live">
        {sharing && transmitterName
          ? `${transmitterName} está transmitindo`
          : 'Ninguém transmitindo agora'}
      </p>
      <ul className="room-roster-list">
        {members.map((member) => (
          <li
            key={member.id}
            className={member.transmitting ? 'is-live' : undefined}
          >
            <span className="room-roster-avatar" aria-hidden="true">
              {(member.name.trim()[0] || '?').toUpperCase()}
            </span>
            <span className="room-roster-meta">
              <strong>{member.name}</strong>
              <em>
                {member.transmitting
                  ? 'Transmitindo tela'
                  : member.role === 'host'
                    ? 'Anfitrião'
                    : 'Na sala'}
              </em>
            </span>
            {member.transmitting && (
              <span className="room-roster-badge">AO VIVO</span>
            )}
          </li>
        ))}
        {members.length === 0 && (
          <li className="room-roster-empty">Aguardando alguém entrar…</li>
        )}
      </ul>
    </aside>
  )
}

function Home({
  onPublic,
  onHost,
  onJoin,
  busy,
  error,
  me,
  displayName,
  onDisplayName,
}: {
  onPublic: () => void
  onHost: () => void
  onJoin: (code: string) => void
  busy: boolean
  error: string | null
  me: Me | null
  displayName: string
  onDisplayName: (name: string) => void
}) {
  const [code, setCode] = useState('')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const normalized = normalizeRoomCode(code)
    if (normalized.length < 4) return
    onJoin(normalized)
  }

  return (
    <section className="hero">
      <div className="hero-copy">
        <p className="brand-hero">Lume</p>
        <h2>Uma sala. Quem transmite, quem assiste.</h2>
        <p>
          Entre na sala pública LUME — veja quem está dentro e quem está
          transmitindo a tela. Sem criar código.
        </p>
        <label className="name-field">
          Seu nome na sala
          <input
            value={displayName}
            onChange={(event) => onDisplayName(event.target.value)}
            placeholder="Como os outros vão te ver"
            autoComplete="nickname"
            maxLength={64}
            aria-label="Seu nome na sala"
          />
        </label>
        <div className="cta-row">
          <button
            className="btn btn-primary"
            type="button"
            onClick={onPublic}
            disabled={busy}
          >
            {busy ? 'Entrando…' : 'Entrar na sala pública'}
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={onHost}
            disabled={busy}
          >
            Criar sala privada
          </button>
        </div>
        {me && !me.anonymous && (
          <p className="viewer-chip">Conectado como {me.name}</p>
        )}
      </div>

      <aside className="hero-panel" aria-label="Entrar com código">
        <h3>Outra sala</h3>
        <p className="hint">
          Se alguém te passou um código privado, cole aqui.
        </p>
        <form className="join-form" onSubmit={submit}>
          <label>
            Código da sala
            <input
              value={code}
              onChange={(event) => setCode(normalizeRoomCode(event.target.value))}
              placeholder="LUME"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              maxLength={12}
              aria-label="Código da sala"
            />
          </label>
          <button
            className="btn btn-secondary"
            type="submit"
            disabled={busy || code.length < 4}
          >
            Entrar
          </button>
        </form>
        {error && <div className="error-banner">{error}</div>}
      </aside>
    </section>
  )
}

function HostRoom({
  roomCode,
  status,
  viewerCount,
  localStream,
  members,
  transmitterName,
  error,
  onShare,
  onCamera,
  onStopShare,
  onEnd,
}: {
  roomCode: string
  status: string
  viewerCount: number
  localStream: MediaStream | null
  members: RosterMember[]
  transmitterName: string | null
  error: string | null
  onShare: () => void
  onCamera: () => void
  onStopShare: () => void
  onEnd: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [support, setSupport] = useState<CaptureSupport>({
    canShareScreen: true,
    preferCamera: false,
    tip: null,
  })
  const sharing = status === 'sharing'
  const media = useMediaMonitor(true)
  const hasLocalAudio =
    !!localStream &&
    localStream.getAudioTracks().some((track) => track.readyState === 'live')

  useEffect(() => {
    setSupport(getCaptureSupport())
  }, [])

  const copyInvite = async () => {
    const link = inviteUrl(roomCode)
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      window.prompt('Copie o código/link da sala:', link)
    }
  }

  const emptyHint = support.preferCamera
    ? 'Neste iPhone, toque em Usar câmera para transmitir agora. A tela do sistema só funciona no Safari.'
    : 'No computador: compartilhe a aba do app (não a tela inteira) e marque “Compartilhar áudio da aba” — assim não vai o som do PC todo.'

  return (
    <section className="room-layout">
      <div className="stage">
        <header className="stage-header">
          <div className="stage-title">
            <strong>Sala {roomCode}</strong>
            <span>
              {sharing
                ? viewerCount === 0
                  ? 'Você está transmitindo — ainda sem espectadores'
                  : viewerCount === 1
                    ? 'Você está transmitindo — 1 pessoa na sala'
                    : `Você está transmitindo — ${viewerCount} pessoas na sala`
                : 'Sala aberta — transmita quando quiser'}
            </span>
          </div>
          <div className="room-chip" title="Código da sala">
            {roomCode}
            <button type="button" onClick={copyInvite}>
              {copied ? 'Copiado' : 'Convidar'}
            </button>
          </div>
        </header>

        <VideoSurface
          stream={localStream}
          volume={media.volume}
          muted={media.muted}
          videoRef={media.videoRef}
          frameRef={media.frameRef}
          isFullscreen={media.isFullscreen}
          onToggleFullscreen={media.toggleFullscreen}
          emptyTitle={
            support.preferCamera
              ? 'Pronto para usar a câmera'
              : 'Ninguém transmitindo ainda'
          }
          emptyHint={emptyHint}
        />

        <MediaControls
          volume={media.volume}
          muted={media.muted}
          disabled={!sharing}
          hasStreamAudio={sharing ? hasLocalAudio : undefined}
          audioHint={
            sharing && !hasLocalAudio
              ? 'Sem áudio. Pare e compartilhe de novo a aba do app com “Compartilhar áudio da aba” marcado.'
              : 'Só o áudio da aba/app entra na live (não o som do PC inteiro).'
          }
          onVolumeChange={media.onVolumeChange}
          onToggleMute={media.onToggleMute}
        />

        <div className="stage-actions">
          <span className="status-pill">
            <span className={`status-dot ${sharing ? 'live' : ''}`} />
            {sharing ? 'Ao vivo' : 'Na sala'}
          </span>
          {!sharing ? (
            support.preferCamera || !support.canShareScreen ? (
              <>
                <button className="btn btn-primary" type="button" onClick={onCamera}>
                  Usar câmera
                </button>
                {support.canShareScreen && (
                  <button className="btn btn-secondary" type="button" onClick={onShare}>
                    Compartilhar tela
                  </button>
                )}
              </>
            ) : (
              <>
                <button className="btn btn-primary" type="button" onClick={onShare}>
                  Transmitir tela
                </button>
                <button className="btn btn-secondary" type="button" onClick={onCamera}>
                  Usar câmera
                </button>
              </>
            )
          ) : (
            <button className="btn btn-secondary" type="button" onClick={onStopShare}>
              Parar transmissão
            </button>
          )}
          <button className="btn btn-danger" type="button" onClick={onEnd}>
            Encerrar sala
          </button>
        </div>
        {support.tip && !sharing && !error && (
          <div className="info-banner">{support.tip}</div>
        )}
        {!support.preferCamera && support.canShareScreen && !sharing && !error && (
          <div className="info-banner">
            Para o som da live chegar na sala, no Chrome marque a opção
            “Compartilhar áudio da aba” (evita o som do PC inteiro).
          </div>
        )}
        {error && <div className="error-banner">{error}</div>}
      </div>

      <RoomRoster
        members={members}
        transmitterName={transmitterName}
        sharing={sharing}
      />
    </section>
  )
}

function ViewerRoom({
  roomCode,
  status,
  remoteStream,
  members,
  transmitterName,
  sharing,
  error,
  onLeave,
}: {
  roomCode: string
  status: string
  remoteStream: MediaStream | null
  members: RosterMember[]
  transmitterName: string | null
  sharing: boolean
  error: string | null
  onLeave: () => void
}) {
  const watching = status === 'watching'
  const media = useMediaMonitor(true)

  const hasRemoteAudio =
    !!remoteStream &&
    remoteStream.getAudioTracks().some((track) => track.readyState === 'live')

  return (
    <section className="room-layout">
      <div className="stage">
        <header className="stage-header">
          <div className="stage-title">
            <strong>Sala {roomCode}</strong>
            <span>
              {watching
                ? transmitterName
                  ? `Assistindo ${transmitterName}`
                  : 'Recebendo a tela'
                : sharing
                  ? 'Conectando à transmissão…'
                  : 'Na sala — aguardando alguém transmitir'}
            </span>
          </div>
          <button className="btn btn-ghost" type="button" onClick={onLeave}>
            Sair
          </button>
        </header>

        <VideoSurface
          stream={remoteStream}
          volume={media.volume}
          muted={media.muted}
          videoRef={media.videoRef}
          frameRef={media.frameRef}
          isFullscreen={media.isFullscreen}
          onToggleFullscreen={media.toggleFullscreen}
          relayRoom={roomCode}
          emptyTitle={
            sharing ? 'Conectando à tela…' : 'Ninguém transmitindo'
          }
          emptyHint={
            sharing
              ? 'A transmissão já começou — estabilizando a imagem.'
              : 'Quando alguém iniciar a transmissão, a tela aparece aqui.'
          }
        />

        <MediaControls
          volume={media.volume}
          muted={media.muted}
          disabled={!watching && !remoteStream}
          hasStreamAudio={watching ? hasRemoteAudio : undefined}
          audioHint="Sem áudio nesta live (quem transmite precisa compartilhar a aba com áudio da aba)."
          onVolumeChange={media.onVolumeChange}
          onToggleMute={media.onToggleMute}
        />

        <div className="stage-actions">
          <span className="status-pill">
            <span className={`status-dot ${watching ? 'live' : ''}`} />
            {watching ? 'Assistindo' : 'Na sala'}
          </span>
        </div>
        {error && <div className="error-banner">{error}</div>}
      </div>

      <RoomRoster
        members={members}
        transmitterName={transmitterName}
        sharing={sharing || watching}
      />
    </section>
  )
}

export default function LumeApp() {
  const [mode, setMode] = useState<Mode>('home')
  const [homeError, setHomeError] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [pending, startTransition] = useTransition()
  const autoJoined = useRef(false)

  const host = useHostSession()
  const viewer = useViewerSession()
  const [lobbyName, setLobbyName] = useState(() => {
    if (typeof window === 'undefined') return 'Visitante'
    try {
      return window.localStorage.getItem('lume-display-name')?.trim() || 'Visitante'
    } catch {
      return 'Visitante'
    }
  })

  useEffect(() => {
    void apiJson<Me>('/api/me').then((result) => {
      if (result.ok) setMe(result.data)
    })
  }, [])

  const syncDisplayName = (name: string) => {
    setLobbyName(name)
    host.setDisplayName(name)
    viewer.setDisplayName(name)
  }

  const goHome = () => {
    host.endSession()
    viewer.leave()
    setHomeError(null)
    const url = new URL(window.location.href)
    url.searchParams.delete('sala')
    window.history.replaceState({}, '', url.pathname)
    startTransition(() => setMode('home'))
  }

  const startHost = async () => {
    setHomeError(null)
    syncDisplayName(lobbyName)
    try {
      await host.start()
      startTransition(() => setMode('host'))
    } catch (err) {
      const raw = err instanceof Error ? err.message : ''
      setHomeError(
        !raw || raw === 'peer_error'
          ? 'Não foi possível criar a sala agora. Tente de novo.'
          : raw,
      )
    }
  }

  const enterPublicRoom = async () => {
    setHomeError(null)
    syncDisplayName(lobbyName)
    const claimed = await apiJson<{
      code: string
      role: 'host' | 'viewer'
      hostToken?: string
    }>('/api/rooms/public', {
      method: 'POST',
      body: '{}',
    })
    if (!claimed.ok) {
      setHomeError(
        claimed.error === 'rate_limited'
          ? 'Muitas tentativas. Aguarde um pouco e tente de novo.'
          : 'Não foi possível entrar na sala pública. Tente de novo.',
      )
      return
    }

    const code = claimed.data.code
    const url = new URL(window.location.href)
    url.searchParams.set('sala', code)
    window.history.replaceState({}, '', url)

    try {
      if (claimed.data.role === 'host' && claimed.data.hostToken) {
        await host.adopt({ code, hostToken: claimed.data.hostToken })
        startTransition(() => setMode('host'))
        return
      }
      await viewer.join(code)
      startTransition(() => setMode('viewer'))
    } catch (err) {
      const raw = err instanceof Error ? err.message : ''
      setHomeError(
        !raw || raw === 'peer_error'
          ? 'Não foi possível entrar na sala pública. Tente de novo.'
          : raw,
      )
    }
  }

  const joinRoom = async (code: string) => {
    setHomeError(null)
    syncDisplayName(lobbyName)
    try {
      await viewer.join(code)
      const url = new URL(window.location.href)
      url.searchParams.set('sala', code)
      window.history.replaceState({}, '', url)
      startTransition(() => setMode('viewer'))
    } catch (err) {
      const raw = err instanceof Error ? err.message : ''
      setHomeError(
        !raw || raw === 'peer_error'
          ? 'Sala não encontrada ou indisponível. Confira o código.'
          : raw,
      )
    }
  }

  useEffect(() => {
    if (autoJoined.current) return
    const sala = readSalaFromUrl()
    if (!sala) return
    autoJoined.current = true
    if (sala === 'LUME') {
      void enterPublicRoom()
    } else {
      void joinRoom(sala)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const busy =
    pending ||
    host.status === 'connecting' ||
    viewer.status === 'connecting'

  return (
    <div className="app-shell">
      <header className="topbar">
        <BrandMark />
        <div className="topbar-actions">
          <ThemeToggle />
          <div className="topbar-meta">
            {mode === 'home' ? 'Salas ao vivo' : 'Dentro da sala'}
          </div>
        </div>
      </header>

      {mode === 'home' && (
        <Home
          onPublic={() => void enterPublicRoom()}
          onHost={startHost}
          onJoin={joinRoom}
          busy={busy}
          error={homeError}
          me={me}
          displayName={lobbyName}
          onDisplayName={syncDisplayName}
        />
      )}

      {mode === 'host' && host.roomCode && (
        <HostRoom
          roomCode={host.roomCode}
          status={host.status}
          viewerCount={host.viewerCount}
          localStream={host.localStream}
          members={host.members}
          transmitterName={host.transmitterName}
          error={host.error}
          onShare={() => void host.startSharing()}
          onCamera={() => void host.startCamera()}
          onStopShare={host.stopSharing}
          onEnd={goHome}
        />
      )}

      {mode === 'viewer' && viewer.roomCode && (
        <ViewerRoom
          roomCode={viewer.roomCode}
          status={viewer.status}
          remoteStream={viewer.remoteStream}
          members={viewer.members}
          transmitterName={viewer.transmitterName}
          sharing={viewer.sharing}
          error={viewer.error}
          onLeave={goHome}
        />
      )}
    </div>
  )
}
