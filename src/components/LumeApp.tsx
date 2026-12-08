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

function VideoSurface({
  stream,
  muted,
  volume = 1,
  emptyTitle,
  emptyHint,
  videoRef,
}: {
  stream: MediaStream | null
  muted?: boolean
  volume?: number
  emptyTitle: string
  emptyHint: string
  videoRef?: RefObject<HTMLVideoElement | null>
}) {
  const localRef = useRef<HTMLVideoElement>(null)
  const ref = videoRef ?? localRef

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.srcObject = stream
    el.volume = Math.min(1, Math.max(0, volume))
    el.muted = muted === true || volume === 0
    if (stream) {
      void el.play().catch(() => undefined)
    }
  }, [stream, ref])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.volume = Math.min(1, Math.max(0, volume))
    el.muted = muted === true || volume === 0
    if (!(muted === true || volume === 0)) {
      void el.play().catch(() => undefined)
    }
  }, [muted, volume, ref])

  const hasLiveVideo =
    !!stream &&
    stream.getVideoTracks().some((track) => {
      if (track.readyState !== 'live' || track.muted) return false
      const settings = track.getSettings?.() ?? {}
      // Ignore PeerJS placeholder canvas (16×16).
      if ((settings.width ?? 0) <= 32 && (settings.height ?? 0) <= 32) return false
      return true
    })

  return (
    <div className="video-frame">
      <video ref={ref} autoPlay playsInline muted={muted === true || volume === 0} />
      {!hasLiveVideo && (
        <div className="video-empty">
          <strong>{emptyTitle}</strong>
          <span>{emptyHint}</span>
        </div>
      )}
    </div>
  )
}

function AudioControls({
  volume,
  muted,
  disabled,
  hasRemoteAudio,
  onVolumeChange,
  onToggleMute,
}: {
  volume: number
  muted: boolean
  disabled?: boolean
  hasRemoteAudio?: boolean
  onVolumeChange: (value: number) => void
  onToggleMute: () => void
}) {
  const silent = muted || volume === 0

  return (
    <div className="audio-bar" aria-label="Áudio da transmissão">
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
      {hasRemoteAudio === false && (
        <span className="audio-hint">
          Sem áudio nesta live (o anfitrião precisa marcar “Compartilhar áudio” no Chrome).
        </span>
      )}
    </div>
  )
}

function Home({
  onHost,
  onJoin,
  busy,
  error,
  me,
}: {
  onHost: () => void
  onJoin: (code: string) => void
  busy: boolean
  error: string | null
  me: Me | null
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
        <h2>Sua tela, ao vivo — só com o link.</h2>
        <p>
          Crie uma sala, copie o link ou o código e envie para quem for assistir.
          Sem login e sem instalação.
        </p>
        <div className="cta-row">
          <button className="btn btn-primary" type="button" onClick={onHost} disabled={busy}>
            {busy ? 'Abrindo sala…' : 'Compartilhar minha tela'}
          </button>
        </div>
        {me && !me.anonymous && (
          <p className="viewer-chip">Conectado como {me.name}</p>
        )}
      </div>

      <aside className="hero-panel" aria-label="Entrar em uma sala">
        <h3>Entrar com código</h3>
        <p className="hint">
          Cole o código de 6 caracteres que você recebeu e assista a transmissão.
        </p>
        <form className="join-form" onSubmit={submit}>
          <label>
            Código da sala
            <input
              value={code}
              onChange={(event) => setCode(normalizeRoomCode(event.target.value))}
              placeholder="ABC123"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              maxLength={8}
              aria-label="Código da sala"
            />
          </label>
          <button
            className="btn btn-secondary"
            type="submit"
            disabled={busy || code.length < 4}
          >
            Assistir transmissão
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
      window.prompt('Copie o link da sala:', link)
    }
  }

  const emptyHint = support.preferCamera
    ? 'Neste iPhone, toque em Usar câmera para transmitir agora. A tela do sistema só funciona no Safari.'
    : 'No computador: inicie o compartilhamento, escolha a janela/tela e marque “Compartilhar áudio” no Chrome se quiser som.'

  return (
    <section className="stage">
      <header className="stage-header">
        <div className="stage-title">
          <strong>Você está transmitindo</strong>
          <span>
            {viewerCount === 0
              ? 'Ninguém assistindo ainda'
              : viewerCount === 1
                ? '1 pessoa assistindo'
                : `${viewerCount} pessoas assistindo`}
          </span>
        </div>
        <div className="room-chip" title="Código da sala">
          {roomCode}
          <button type="button" onClick={copyInvite}>
            {copied ? 'Copiado' : 'Copiar link'}
          </button>
        </div>
      </header>

      <VideoSurface
        stream={localStream}
        muted
        emptyTitle={
          support.preferCamera ? 'Pronto para usar a câmera' : 'Tela ainda não compartilhada'
        }
        emptyHint={emptyHint}
      />

      <div className="stage-actions">
        <span className="status-pill">
          <span className={`status-dot ${sharing ? 'live' : ''}`} />
          {sharing ? 'Ao vivo' : 'Sala pronta'}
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
                Iniciar compartilhamento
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
          Para o som da live chegar nos espectadores, no Chrome marque a opção
          “Compartilhar áudio do sistema/aba” na janela de permissão.
        </div>
      )}
      {error && <div className="error-banner">{error}</div>}
    </section>
  )
}

function ViewerRoom({
  roomCode,
  status,
  remoteStream,
  error,
  onLeave,
}: {
  roomCode: string
  status: string
  remoteStream: MediaStream | null
  error: string | null
  onLeave: () => void
}) {
  const watching = status === 'watching'
  const videoRef = useRef<HTMLVideoElement>(null)
  // Start muted so autoplay works; user enables sound with a click.
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(true)
  const lastVolume = useRef(1)

  const hasRemoteAudio =
    !!remoteStream &&
    remoteStream.getAudioTracks().some((track) => track.readyState === 'live')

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

  return (
    <section className="stage">
      <header className="stage-header">
        <div className="stage-title">
          <strong>Assistindo a sala {roomCode}</strong>
          <span>{watching ? 'Recebendo a tela' : 'Aguardando o compartilhamento…'}</span>
        </div>
        <button className="btn btn-ghost" type="button" onClick={onLeave}>
          Sair
        </button>
      </header>

      <VideoSurface
        stream={remoteStream}
        volume={volume}
        muted={muted}
        videoRef={videoRef}
        emptyTitle="Aguardando a tela"
        emptyHint="Quando o anfitrião começar a compartilhar, a imagem aparece aqui."
      />

      <AudioControls
        volume={volume}
        muted={muted}
        disabled={!watching && !remoteStream}
        hasRemoteAudio={watching ? hasRemoteAudio : undefined}
        onVolumeChange={onVolumeChange}
        onToggleMute={onToggleMute}
      />

      <div className="stage-actions">
        <span className="status-pill">
          <span className={`status-dot ${watching ? 'live' : ''}`} />
          {watching ? 'Conectado' : 'Na sala'}
        </span>
      </div>
      {error && <div className="error-banner">{error}</div>}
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

  useEffect(() => {
    void apiJson<Me>('/api/me').then((result) => {
      if (result.ok) setMe(result.data)
    })
  }, [])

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
    try {
      await host.start()
      startTransition(() => setMode('host'))
    } catch (err) {
      setHomeError(
        err instanceof Error
          ? err.message
          : 'Não foi possível criar a sala agora. Tente de novo.',
      )
    }
  }

  const joinRoom = async (code: string) => {
    setHomeError(null)
    try {
      await viewer.join(code)
      const url = new URL(window.location.href)
      url.searchParams.set('sala', code)
      window.history.replaceState({}, '', url)
      startTransition(() => setMode('viewer'))
    } catch (err) {
      setHomeError(
        err instanceof Error
          ? err.message
          : 'Sala não encontrada ou indisponível. Confira o código.',
      )
    }
  }

  useEffect(() => {
    if (autoJoined.current) return
    const sala = readSalaFromUrl()
    if (!sala) return
    autoJoined.current = true
    void joinRoom(sala)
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
            {mode === 'home' ? 'Compartilhamento por link' : 'Sessão ativa'}
          </div>
        </div>
      </header>

      {mode === 'home' && (
        <Home
          onHost={startHost}
          onJoin={joinRoom}
          busy={busy}
          error={homeError}
          me={me}
        />
      )}

      {mode === 'host' && host.roomCode && (
        <HostRoom
          roomCode={host.roomCode}
          status={host.status}
          viewerCount={host.viewerCount}
          localStream={host.localStream}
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
          error={viewer.error}
          onLeave={goHome}
        />
      )}

      {mode === 'home' && (
        <p className="footer-note">
          Qualquer pessoa com o link ou código entra na live. App instalável
          (PWA): no celular, use “Adicionar à tela inicial”. A sinalização usa o
          PeerServer público do PeerJS; o áudio/vídeo vai peer-to-peer com STUN
          do Google.
        </p>
      )}
    </div>
  )
}
