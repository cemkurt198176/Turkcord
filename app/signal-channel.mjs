// Keep WebRTC's ordered delivery and backpressure while protecting application frames
// in the main process. The renderer never receives session keys.
export const channelLabels = {
  history: 'turkcord/signal/history/1',
  files: 'turkcord/signal/files/1',
  wolfjam: 'turkcord/signal/wolfjam/1',
};

const encoder = new TextEncoder();
export class SignalChannel extends EventTarget {
  constructor(raw, grant, kind, run) {
    super();
    this.raw = raw;
    this.grant = grant;
    this.kind = kind;
    this.run = run;
    this.ordered = raw.ordered;
    this.maxRetransmits = raw.maxRetransmits;
    this.maxPacketLifeTime = raw.maxPacketLifeTime;
    this.outgoing = Promise.resolve();
    this.incoming = Promise.resolve();
    this.outBytes = 0;
    this.inBytes = 0;
    this.inCount = 0;
    this.outCount = 0;
    this.ended = false;
    raw.addEventListener('open', () => this.fire(new Event('open')));
    raw.addEventListener('close', () => this.finish());
    raw.addEventListener('error', () => this.close());
    raw.addEventListener('bufferedamountlow', () => this.low());
    raw.addEventListener('message', event => this.receive(event.data));
  }
  get readyState() { return this.ended ? 'closed' : this.raw.readyState; }
  get bufferedAmount() { return this.outBytes + this.raw.bufferedAmount; }
  get bufferedAmountLowThreshold() { return this.raw.bufferedAmountLowThreshold; }
  set bufferedAmountLowThreshold(value) { this.raw.bufferedAmountLowThreshold = value; }
  fire(event) {
    this.dispatchEvent(event);
    this['on' + event.type]?.(event);
  }
  low() {
    if (!this.ended && this.bufferedAmount <= this.bufferedAmountLowThreshold)
      this.fire(new Event('bufferedamountlow'));
  }
  async transform(op, data) {
    const {scope, localCall, remoteCall, signalEndpoint, remoteId, revoked, authorize} = this.grant;
    const action = this.kind === 'wolfjam' ? 'media' : 'exchange';
    const allowed = () => this.readyState === 'open' && !revoked.aborted && this.grant.expiresAt > Date.now();
    if (!allowed() || !await authorize({scope,action})) throw Error('Channel closed');
    const result = await this.run(op, {
      id: signalEndpoint || remoteId, scope, kind: this.kind,
      fromCall: localCall, toCall: remoteCall, data,
    });
    if (!allowed() || !await authorize({scope,action}) || typeof result !== 'string') throw Error('Channel closed');
    return result;
  }
  send(data) {
    if (typeof data !== 'string' || this.readyState !== 'open') throw Error('Channel closed');
    const bytes = encoder.encode(data).length;
    if (bytes > 16384 || this.outBytes + bytes > 512 * 1024 || this.outCount >= 128)
      throw Error('Channel queue full');
    this.outCount++;
    this.outBytes += bytes;
    this.outgoing = this.outgoing.then(async () => {
      const sealed = await this.transform('sealDataChannel', data);
      this.raw.send(sealed);
    }).catch(() => this.close()).finally(() => {
      this.outCount--;
      this.outBytes -= bytes;
      this.low();
    });
  }
  receive(data) {
    if (this.ended) return;
    if (typeof data !== 'string' || data.length > 65536 || this.inCount >= 128 ||
        this.inBytes + data.length > 1024 * 1024) return this.close();
    this.inCount++;
    this.inBytes += data.length;
    this.incoming = this.incoming.then(async () => {
      const plain = await this.transform('openDataChannel', data);
      this.fire(new MessageEvent('message', { data: plain }));
    }).catch(() => this.close()).finally(() => {
      this.inCount--;
      this.inBytes -= data.length;
    });
  }
  finish() {
    if (this.ended) return;
    this.ended = true;
    this.fire(new Event('close'));
  }
  close() {
    if (this.ended) return;
    this.finish();
    this.raw.close();
  }
}
