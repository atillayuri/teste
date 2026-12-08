import { useEffect, useRef, useState, useTransition } from 'react'
import type { FormEvent } from 'react'
import './App.css'
import { useHostSession } from './hooks/useHostSession'
import { useViewerSession } from './hooks/useViewerSession'
import { inviteUrl, normalizeRoomCode, readSalaFromUrl } from './lib/room'

type Mode = 'home' | 'host' | 'viewer'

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
  emptyTitle,
  emptyHint,
}: {
  stream: MediaStream | null
  muted?: boolean
  emptyTitle: string
  emptyHint: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    el.srcObject = stream
    if (stream) {
      void el.play().catch(() => {
        /* autoplay may require user gesture for audio; muted hosts are fine */
      })
    }
  }, [stream])

  const hasLiveVideo =
    !!stream &&
    stream.getVideoTracks().some((track) => track.readyState === 'live' && !track.muted)

  return (
    <div className="video-frame">
      <video ref={videoRef} autoPlay playsInline muted={muted} />
      {!hasLiveVideo && (
        <div className="video-empty">
          <strong>{emptyTitle}</strong>
          <span>{emptyHint}</span>
        </div>
      )}
    </div>
  )
}

function Home({
  onHost,
  onJoin,
  busy,
  error,
}: {
  onHost: () => void
  onJoin: (code: string) => void
  busy: boolean
  error: string | null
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
        <h2>Sua tela, ao vivo — como numa chamada.</h2>
        <p>
          Crie uma sala, compartilhe o código e transmita a tela para quem estiver
          assistindo. Sem instalação.
        </p>
        <div className="cta-row">
          <button className="btn btn-primary" type="button" onClick={onHost} disabled={busy}>
            {busy ? 'Abrindo sala…' : 'Compartilhar minha tela'}
          </button>
        </div>
      </div>

      <aside className="hero-panel" aria-label="Entrar em uma sala">
        <h3>Entrar com código</h3>
        <p className="hint">Peça o código de 6 letras a quem está transmitindo.</p>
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
  onStopShare,
  onEnd,
}: {
  roomCode: string
  status: string
  viewerCount: number
  localStream: MediaStream | null
  error: string | null
  onShare: () => void
  onStopShare: () => void
  onEnd: () => void
}) {
  const [copied, setCopied] = useState(false)
  const sharing = status === 'sharing'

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
        emptyTitle="Tela ainda não compartilhada"
        emptyHint="Clique em “Iniciar compartilhamento” e escolha a janela ou o monitor."
      />

      <div className="stage-actions">
        <span className="status-pill">
          <span className={`status-dot ${sharing ? 'live' : ''}`} />
          {sharing ? 'Ao vivo' : 'Sala pronta'}
        </span>
        {!sharing ? (
          <button className="btn btn-primary" type="button" onClick={onShare}>
            Iniciar compartilhamento
          </button>
        ) : (
          <button className="btn btn-secondary" type="button" onClick={onStopShare}>
            Parar tela
          </button>
        )}
        <button className="btn btn-danger" type="button" onClick={onEnd}>
          Encerrar sala
        </button>
      </div>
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
        emptyTitle="Aguardando a tela"
        emptyHint="Quando o anfitrião começar a compartilhar, a imagem aparece aqui."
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

export default function App() {
  const [mode, setMode] = useState<Mode>('home')
  const [homeError, setHomeError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const autoJoined = useRef(false)

  const host = useHostSession()
  const viewer = useViewerSession()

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
    } catch {
      setHomeError('Não foi possível criar a sala agora. Tente de novo.')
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
    } catch {
      setHomeError('Sala não encontrada ou indisponível. Confira o código.')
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
        <div className="topbar-meta">
          {mode === 'home' ? 'Compartilhamento de tela' : 'Sessão ativa'}
        </div>
      </header>

      {mode === 'home' && (
        <Home onHost={startHost} onJoin={joinRoom} busy={busy} error={homeError} />
      )}

      {mode === 'host' && host.roomCode && (
        <HostRoom
          roomCode={host.roomCode}
          status={host.status}
          viewerCount={host.viewerCount}
          localStream={host.localStream}
          error={host.error}
          onShare={() => void host.startSharing()}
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
          Funciona melhor no Chrome, Edge ou Firefox. A transmissão usa conexão
          direta entre os navegadores.
        </p>
      )}
    </div>
  )
}
