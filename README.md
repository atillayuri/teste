# Lume

Compartilhamento de tela autenticado no navegador — crie uma sala, envie o código e transmita como numa chamada.

## Acesso

Publique o app como **privado** ou **equipe**. Criar ou entrar em salas exige login do Cursor. O código curto sozinho não basta: o servidor só entrega o identificador WebRTC e um token de chamada a quem está autenticado.

## Terceiros

- **PeerJS PeerServer (público):** sinalização WebRTC (troca de oferta/resposta).
- **STUN do Google:** ajuda os navegadores a atravessar NAT.
- O áudio/vídeo da tela trafega peer-to-peer entre os participantes.

## PWA

O app inclui `manifest.webmanifest` e service worker (`/sw.js`) para instalação na tela inicial. APIs de sala não são cacheadas.

## Desenvolvimento

```bash
npm install
npm run dev
```

No ambiente local a identidade é **simulada** (`cursor/identity.dev.ts`).

```bash
npm run build
```
