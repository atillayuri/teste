# Lume

Compartilhamento de tela no navegador — crie uma sala, envie o link/código e transmita. **Sem login.**

## Como usar

1. Abra o app e clique em **Compartilhar minha tela**.
2. Copie o código ou o link (`?sala=CODIGO`) e envie.
3. Inicie o compartilhamento (ou use a câmera no celular).
4. Quem abrir o link assiste ao vivo.

Quem cria a sala recebe um `hostToken` secreto (só no navegador do anfitrião) para encerrar a sala e aceitar conexões. O código público não basta para se passar pelo anfitrião.

## PWA

Inclui `manifest.webmanifest` e service worker (`/sw.js`). APIs de sala não são cacheadas.

## Terceiros

- **PeerJS PeerServer (público):** sinalização WebRTC.
- **STUN do Google:** ajuda a atravessar NAT.
- Áudio/vídeo trafegam peer-to-peer.

## Desenvolvimento

```bash
npm install
npm run dev
```

```bash
npm run build
```
