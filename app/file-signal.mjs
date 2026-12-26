export const FILE_BLOCK_BYTES = 65536;
export const FILE_FRAGMENT_BYTES = 8192;
export const PACKET_FILE_FRAGMENT_BYTES = 32768;
export const PACKET_FILE_MAX_TEXT = 45000;
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_BLOCKS = (100 * 1024 * 1024) / FILE_BLOCK_BYTES;

function base64Length(value) {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if (padding && BASE64.indexOf(value.at(-padding - 1)) % (padding === 2 ? 16 : 4) !== 0) return 0;
  return (value.length / 4) * 3 - padding;
}

export function parseFilePacket(payload, { packetFallback = true } = {}) {
  if (typeof payload !== 'string' || payload.length > (packetFallback ? PACKET_FILE_MAX_TEXT : 12500))
    return null;
  let packet;
  try {
    packet = JSON.parse(payload);
  } catch {
    return null;
  }
  if (
    !packet ||
    typeof packet !== 'object' ||
    Array.isArray(packet) ||
    !Number.isSafeInteger(packet.token) ||
    packet.token < 1
  )
    return null;
  const size = Object.keys(packet).length;
  if (packet.type === 'get') {
    const chunk = Object.hasOwn(packet, 'chunk');
    return size === (chunk ? 6 : 5) &&
      (!chunk || (packetFallback && packet.chunk === PACKET_FILE_FRAGMENT_BYTES)) &&
      typeof packet.id === 'string' &&
      packet.id.length > 0 &&
      packet.id.length <= 160 &&
      typeof packet.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(packet.digest) &&
      Number.isSafeInteger(packet.block) &&
      packet.block >= 0 &&
      packet.block < MAX_BLOCKS
      ? packet
      : null;
  }
  if (packet.type === 'part') {
    const bytes = base64Length(packet.data),
      maximum = packetFallback ? PACKET_FILE_FRAGMENT_BYTES : FILE_FRAGMENT_BYTES;
    return size === 4 &&
      bytes > 0 &&
      bytes <= maximum &&
      Number.isSafeInteger(packet.offset) &&
      packet.offset >= 0 &&
      packet.offset % FILE_FRAGMENT_BYTES === 0 &&
      packet.offset + bytes <= FILE_BLOCK_BYTES
      ? packet
      : null;
  }
  return size === 2 && ['end', 'absent'].includes(packet.type) ? packet : null;
}

export function validFileSignal(data) {
  return Boolean(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === 2 &&
      data.kind === 'file' &&
      parseFilePacket(data.payload)
  );
}

// Logical ordered send queue over authenticated peer-network signaling.
// AttachmentChannel receives packet fragments through the same message-event
// interface it uses for RTCDataChannel.
export class PacketFilePipe extends EventTarget {
  constructor(transmit) {
    super();
    this.transmit = transmit;
    this.readyState = 'open';
    this.bufferedAmount = 0;
    this.bufferedAmountLowThreshold = 16384;
    this.tail = Promise.resolve();
  }
  send(data) {
    if (this.readyState !== 'open' || !parseFilePacket(data) || this.bufferedAmount + data.length > 128000)
      throw Error('Dosya bağlantısı hazır değil.');
    this.bufferedAmount += data.length;
    this.tail = this.tail
      .then(async () => {
        if (this.readyState === 'open') await this.transmit(data);
      })
      .catch(() => this.close())
      .finally(() => {
        this.bufferedAmount -= data.length;
        if (this.bufferedAmount <= this.bufferedAmountLowThreshold)
          this.dispatchEvent(new Event('bufferedamountlow'));
      });
  }
  receive(data) {
    if (this.readyState === 'open' && parseFilePacket(data))
      this.dispatchEvent(new MessageEvent('message', { data }));
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}

// Each encrypted 32 KiB fragment expands to about 60 KiB on the HTTPS relay.
// Reserving one file packet every 1.5 seconds keeps the file lane around
// 40 messages and 2.4 MB of encoded data/minute per device, leaving room
// for authenticated peer acknowledgements, call signaling and history.
export function fileRelaySlot(previous, now) {
  const slot = Math.max(previous || 0, now);
  return slot - now > 60000 ? null : { wait: slot - now, next: slot + 1500 };
}
