# Lume

Compartilhamento de tela ao vivo no navegador — crie uma sala, envie o código e transmita como numa chamada.

## Como usar

1. Abra o app e clique em **Compartilhar minha tela**.
2. Copie o código (ou o link) e envie para quem for assistir.
3. Clique em **Iniciar compartilhamento** e escolha a janela ou o monitor.
4. Quem receber o código entra em **Assistir transmissão**.

## Desenvolvimento

```bash
npm install
npm run dev
```

```bash
npm run build
```

A sinalização WebRTC usa o PeerServer público do PeerJS; o vídeo/áudio vai peer-to-peer entre os navegadores.
