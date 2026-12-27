import { t } from './i18n.js';

export async function connectShareSound(context, gain, token, interrupted, api = window.desktop?.shareAudio) {
  let node, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    node?.disconnect();
    node?.port.close();
    if (api && token) void api.stop(token).catch(() => {});
  };
  try {
    if (!api || !token) throw Error();
    await context.audioWorklet.addModule(new URL('./share-sound-worklet.js', import.meta.url));
    node = new AudioWorkletNode(context, 'turkcord-share-sound', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    if (!await api.start(token)) throw Error();
    node.connect(gain);
  } catch {
    close();
    throw Error(t('Yayın sesi başlatılamadı. Ses paylaşımını kapatıp tekrar deneyebilirsin.'));
  }
  async function pump() {
    try {
      while (!closed) {
        const bytes = await api.read(token);
        if (closed || !bytes?.byteLength) break;
        const packet = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer : bytes.slice().buffer;
        node.port.postMessage(packet, [packet]);
      }
    } finally {
      if (!closed) { close(); interrupted(); }
    }
  }
  void pump().catch(() => {});
  return close;
}
