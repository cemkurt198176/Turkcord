import { t } from './i18n.js';
import { attachFileChannel } from './attachment-channel.js';
import { SignalChannel, channelLabels } from './signal-channel.mjs';
import { attachHistoryChannel } from './sync-channel.mjs';
import { captureLimit, senderBudget, bridgeVideoBitrate } from './bandwidth.js';

const lanes = [
  ['voice', 'audio'],
  ['camera', 'video'],
  ['screen', 'video'],
  ['system', 'audio'],
];
const DIRECT_ICE_GRACE = 8000;

// A bridge round advertises only the original SDP media/DTLS/ICE parameters.
// The sole remote candidate is synthesized at each endpoint from its own
// authorized local forwarding socket. The address never goes to the peer.
export function bridgeDescription(description) {
  return {
    type: description.type,
    sdp: description.sdp.replace(/^a=(?:candidate:[^\r\n]*|end-of-candidates)(?:\r?\n|$)/gm, ''),
  };
}

export function bridgeCandidate(sdp, { address, port } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error(t('Medya köprüsü bağlantı noktası geçersiz.'));
  const octets = typeof address === 'string' ? address.split('.') : [];
  if (
    octets.length !== 4 ||
    octets.some((part) => !/^(?:0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255) ||
    Number(octets[0]) === 0 ||
    Number(octets[0]) >= 224
  )
    throw Error(t('Medya köprüsü yerel adresi geçersiz.'));
  const lines = sdp.split(/\r?\n/),
    media = [];
  let sessionUfrag = '',
    bundle = '',
    current = null;
  for (const line of lines) {
    if (line.startsWith('a=group:BUNDLE '))
      bundle = line.slice('a=group:BUNDLE '.length).trim().split(/\s+/)[0];
    if (line.startsWith('m=')) {
      current = { index: media.length, mid: '', ufrag: '' };
      media.push(current);
    } else if (line.startsWith('a=mid:') && current) current.mid = line.slice(6);
    else if (line.startsWith('a=ice-ufrag:')) {
      if (current) current.ufrag = line.slice(12);
      else sessionUfrag = line.slice(12);
    }
  }
  const section = media.find((item) => item.mid === bundle) || media[0],
    ufrag = section?.ufrag || sessionUfrag;
  if (!section?.mid || !ufrag || !/^[A-Za-z0-9+/_-]{1,256}$/.test(ufrag))
    throw Error(t('Medya köprüsü için ICE bilgisi eksik.'));
  return {
    candidate:
      'candidate:tcbridge 1 udp 2113937151 ' + address + ' ' + port + ' typ host generation 0 ufrag ' + ufrag,
    sdpMid: section.mid,
    sdpMLineIndex: section.index,
    usernameFragment: ufrag,
  };
}

// The signaling provider supplies a single authenticated remote device, room,
// purpose and lease per session. Exactly one endpoint is designated offerer.
export async function connectPeer(
  grant,
  { history, loadLocal, onJam, onRemote = () => {}, onState = () => {}, onChange = () => {}, onError = () => {} }
) {
  const { scope, purpose, offerer, signal, authorize, revoked } = grant;
  const call = purpose === 'call';
  const permission = call ? 'media' : 'exchange';
  // Embedded sessions expose a sliding deadline based on authenticated
  // heartbeats. Fixed-deadline grants from other providers still expire once.
  function remaining() {
    const deadline = grant.expiresAt;
    return Number.isSafeInteger(deadline) ? deadline - Date.now() : 0;
  }
  if (
    !['history', 'call'].includes(purpose) ||
    !/^((server\/[\w.:-]+\/)|dm\/)[\w.:-]+$/.test(scope) ||
    !grant.remoteId ||
    typeof offerer !== 'boolean' ||
    remaining() <= 0 ||
    !revoked ||
    revoked.aborted ||
    (await authorize({ scope, action: permission })) !== true
  )
    throw Error('A current scoped peer grant is required');
  const canBridge =
    call && typeof grant.mediaBridge?.open === 'function' && typeof grant.mediaBridge?.close === 'function';
  const bridgeMode = canBridge && grant.bridgeMode === true;
  if (grant.bridgeMode && !bridgeMode) throw Error(t('Medya köprüsü bu eşte kullanılamıyor.'));
  const pc = new RTCPeerConnection(
    bridgeMode ? { iceServers: [], bundlePolicy: 'max-bundle' } : { iceServers: grant.iceServers || [] }
  );
  const senders = new Map(),
    pendingIce = [],
    localIce = [];
  let ended = false,
    journal,
    files,
    unsubscribe,
    lease,
    connectTimer,
    incoming = Promise.resolve(),
    outgoing = Promise.resolve();
  let disconnectedTimer,
    directTimer,
    bridgeOpening,
    descriptionSent,
    remoteWireSDP,
    bridgeOpenRequested = false,
    bridgeOpened = false,
    remoteBridgeCapable = false,
    bridgeRequested = false;
  function releaseBridge() {
    if (bridgeOpenRequested)
      void Promise.resolve()
        .then(() => grant.mediaBridge.close())
        .catch(() => {});
  }
  let jamChannel, detachJam;
  function close(reason) {
    if (ended) return;
    ended = true;
    clearTimeout(lease);
    clearTimeout(connectTimer);
    clearTimeout(disconnectedTimer);
    clearTimeout(directTimer);
    revoked.removeEventListener('abort', cancel);
    unsubscribe?.();
    detachJam?.();
    journal?.close();
    files?.close();
    pc.close();
    releaseBridge();
    onState('closed');
    if (reason) onError(reason);
  }
  const cancel = () => close();
  function checkLease() {
    if (ended) return;
    const duration = remaining();
    if (duration <= 0 || revoked.aborted) return close();
    lease = setTimeout(checkLease, Math.min(2147483647, duration));
  }
  function send(packet) {
    outgoing = outgoing
      .then(async () => {
        if (!ended && !revoked.aborted && remaining() > 0) await signal.send(packet);
      })
      .catch(close);
    return outgoing;
  }
  function sendDescription() {
    const description = pc.localDescription.toJSON();
    descriptionSent = send({
      description: bridgeMode ? bridgeDescription(description) : description,
      ...(canBridge ? { bridgeCapable: true } : {}),
      ...(bridgeMode ? { bridgeMode: true } : {}),
    });
    for (const candidate of localIce.splice(0)) send({ candidate });
    return descriptionSent;
  }
  async function attachBridge() {
    if (!bridgeMode || bridgeOpening) return bridgeOpening;
    bridgeOpening = (async () => {
      // Both signed SDP directions must have reached the native authorization
      // boundary before the loopback forwarding socket is requested.
      await descriptionSent;
      if (ended || revoked.aborted || (await authorize({ scope, action: permission })) !== true) return;
      if (ended) return;
      bridgeOpenRequested = true;
      const localAddress = await grant.mediaBridge.open();
      if (ended || revoked.aborted) {
        releaseBridge();
        return;
      }
      await pc.addIceCandidate(bridgeCandidate(pc.remoteDescription.sdp, localAddress));
      bridgeOpened = true;
    })();
    return bridgeOpening;
  }
  function maybeBridge() {
    if (
      ended ||
      bridgeMode ||
      !canBridge ||
      !remoteBridgeCapable ||
      bridgeRequested ||
      !pc.remoteDescription ||
      pc.connectionState === 'connected'
    )
      return;
    bridgeRequested = true;
    if (offerer) grant.requestBridge?.();
    else void send({ bridgeRequest: true });
  }
  function armDirectGrace() {
    if (
      ended ||
      bridgeMode ||
      !canBridge ||
      !remoteBridgeCapable ||
      bridgeRequested ||
      directTimer ||
      pc.connectionState === 'connected'
    )
      return;
    directTimer = setTimeout(() => {
      directTimer = null;
      maybeBridge();
    }, DIRECT_ICE_GRACE);
  }
  function bind(channel) {
    const kind = Object.keys(channelLabels).find(k => channelLabels[k] === channel.label);
    const peer = globalThis.window?.desktop?.peer;
    if (!kind || !peer || ended || !channel.ordered || channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
      channel.close();
      return;
    }
    channel = new SignalChannel(channel,grant,kind,(op,arg) => peer.run(op,arg));
    if (call && onJam && !jamChannel && kind === 'wolfjam') {
      jamChannel = channel;
      detachJam = onJam(grant, channel);
      return;
    }
    if (!call && loadLocal && kind === 'files' && !files) {
      files = attachFileChannel(channel, { scope, history, authorize, loadLocal });
      return;
    }
    if (call || journal || kind !== 'history') {
      channel.close();
      return;
    }
    journal = attachHistoryChannel(channel, { scope, history, authorize, onChange, onError: close });
  }
  const laneAllowed = (lane, side) => !grant.lanesAllowed || grant.lanesAllowed(lane, side);
  function direction(lane) {
    const send = laneAllowed(lane, 'send'),
      receive = laneAllowed(lane, 'receive');
    return send ? (receive ? 'sendrecv' : 'sendonly') : receive ? 'recvonly' : 'inactive';
  }
  const remoteTracks = new Set();
  function collect() {
    if (!call) return;
    const transceivers = pc.getTransceivers();
    if (transceivers.length !== lanes.length) throw Error('Unexpected media layout');
    lanes.forEach(([lane, kind], i) => {
      const t = transceivers[i];
      if (t.receiver.track.kind !== kind) throw Error('Unexpected media kind');
      t.direction = direction(lane);
      senders.set(lane, t.sender);
      if (laneAllowed(lane, 'receive') && !remoteTracks.has(t.receiver.track)) {
        remoteTracks.add(t.receiver.track);
        onRemote(lane, t.receiver.track);
      }
    });
  }
  async function receive(packet) {
    if (ended) return;
    if (revoked.aborted || remaining() <= 0 || (await authorize({ scope, action: permission })) !== true) {
      close();
      return;
    }
    if (ended) return;
    if (packet.bridgeRequest === true) {
      if (offerer && !bridgeMode) maybeBridge();
      return;
    }
    if ('candidate' in packet) {
      if (bridgeMode) return;
      if (pc.remoteDescription) await pc.addIceCandidate(packet.candidate);
      else if (pendingIce.length < 128) pendingIce.push(packet.candidate);
      else throw Error('Too many queued ICE candidates');
      return;
    }
    const description = packet.description;
    if (
      !description ||
      description.type !== (offerer ? 'answer' : 'offer') ||
      typeof description.sdp !== 'string' ||
      description.sdp.length > 131072
    )
      throw Error('Unexpected session description');
    if (Boolean(packet.bridgeMode) !== bridgeMode) throw Error(t('Medya köprüsü görüşme modu uyuşmuyor.'));
    if (pc.remoteDescription) {
      if (description.sdp === remoteWireSDP) return;
      throw Error('Unexpected session description');
    }
    remoteWireSDP = description.sdp;
    remoteBridgeCapable = packet.bridgeCapable === true || bridgeMode;
    await pc.setRemoteDescription(bridgeMode ? bridgeDescription(description) : description);
    collect();
    for (const candidate of pendingIce.splice(0)) await pc.addIceCandidate(candidate);
    if (!offerer) {
      await pc.setLocalDescription(await pc.createAnswer());
      sendDescription();
    }
    if (bridgeMode) await attachBridge();
    else armDirectGrace();
  }
  revoked.addEventListener('abort', cancel, { once: true });
  if (revoked.aborted) {
    close();
    throw Error('Peer grant revoked');
  }
  checkLease();
  if (ended) throw Error('Peer grant expired');
  connectTimer = setTimeout(
    () =>
      close(
        Error(
          t('Medya bağlantısı kurulamadı. Doğrudan bağlantı engelleniyorsa Ağ ayarlarında bir TURN sunucusu tanımlayın.')
        )
      ),
    45000
  );
  try {
    unsubscribe = signal.subscribe((packet) => {
      incoming = incoming.then(() => receive(packet)).catch(close);
    });
    pc.onicecandidate = (event) => {
      if (bridgeMode || !event.candidate) return;
      const candidate = event.candidate.toJSON();
      if (descriptionSent) send({ candidate });
      else if (localIce.length < 128) localIce.push(candidate);
      else close(Error('Too many queued ICE candidates'));
    };
    pc.ondatachannel = (event) => {
      try {
        bind(event.channel);
      } catch (error) {
        close(error);
      }
    };
    pc.onconnectionstatechange = () => {
      if (ended) return;
      if (pc.connectionState === 'failed') {
        if (!bridgeMode && canBridge && remoteBridgeCapable) {
          armDirectGrace();
          if (!disconnectedTimer)
            disconnectedTimer = setTimeout(
              () => close(Error(t('Eşin medya bağlantısı kesildi. Yeniden bağlanılıyor.'))),
              22000
            );
          onState(pc.connectionState);
          return;
        }
        close(Error(t('Ses ve görüntü bağlantısı kesildi. Ağdaki eş ve TURN ayarlarını kontrol edin.')));
        return;
      }
      if (pc.connectionState === 'closed') {
        close();
        return;
      }
      if (pc.connectionState === 'connected') {
        clearTimeout(connectTimer);
        clearTimeout(disconnectedTimer);
        disconnectedTimer = null;
        clearTimeout(directTimer);
        directTimer = null;
        grant.connected?.();
      }
      if (pc.connectionState === 'disconnected') {
        clearTimeout(disconnectedTimer);
        armDirectGrace();
        disconnectedTimer = setTimeout(
          () => close(Error(t('Eşin medya bağlantısı kesildi. Yeniden bağlanılıyor.'))),
          !bridgeMode && canBridge && remoteBridgeCapable ? 22000 : 10000
        );
      }
      onState(pc.connectionState);
    };
    if (offerer) {
      if (call) for (const [lane, kind] of lanes) pc.addTransceiver(kind, { direction: direction(lane) });
      else {
        bind(pc.createDataChannel(channelLabels.history, { ordered: true }));
        if (loadLocal) bind(pc.createDataChannel(channelLabels.files, { ordered: true }));
      }
      if (call && onJam && pc.createDataChannel) bind(pc.createDataChannel(channelLabels.wolfjam, { ordered:true }));
      await pc.setLocalDescription(await pc.createOffer());
      sendDescription();
    }
  } catch (error) {
    close();
    throw error;
  }
  let mutation = Promise.resolve();
  function publish(tracks, prefs, context = {}) {
    mutation = mutation
      .then(async () => {
        if (ended || !call || pc.connectionState !== 'connected') return;
        if (revoked.aborted || remaining() <= 0 || (await authorize({ scope, action: 'media' })) !== true) {
          close();
          return;
        }
        const activeLanes = [...senders.keys()].filter(
          (lane) => laneAllowed(lane, 'send') && (!grant.wantsLane || grant.wantsLane(lane)) && tracks[lane]
        );
        const nativePath = bridgeMode ? await grant.mediaBridge.status?.().catch(() => null) : null;
        for (const [lane, sender] of senders) {
          const track = activeLanes.includes(lane) ? tracks[lane] : null;
          if (ended) return;
          if (sender.track !== track) await sender.replaceTrack(track);
          if (!track) continue;
          const params = sender.getParameters(),
            encoding = params.encodings?.[0];
          if (!encoding) continue;
          const { height: sourceHeight, width: sourceWidth } = track.getSettings();
          const limits = senderBudget(lane, prefs, { ...context, sourceHeight, sourceWidth });
          let preference = params.degradationPreference;
          if (track.kind === 'video') {
            const desired = captureLimit(prefs, lane, context.server).height;
            limits.scaleResolutionDownBy = sourceHeight && desired ? Math.max(1, sourceHeight / desired) : 1;
            if (bridgeMode)
              limits.maxBitrate = Math.min(
                limits.maxBitrate,
                bridgeVideoBitrate(lane, {
                  path: nativePath?.path,
                  peerCount: context.bridgePeers,
                  lanes: activeLanes,
                  prefs,
                  server: context.server,
                })
              );
            preference =
              (lane === 'screen' && prefs.streamContent !== 'motion') ||
              (lane === 'camera' && prefs.bandwidth === 'quality')
                ? 'maintain-resolution'
                : 'balanced';
          }
          if (
            params.degradationPreference !== preference ||
            Object.entries(limits).some(([k, v]) => encoding[k] !== v)
          ) {
            if (preference) params.degradationPreference = preference;
            Object.assign(encoding, limits);
            await sender.setParameters(params);
          }
        }
      })
      .catch(close);
    return mutation;
  }
  async function screenStats(inbound) {
    if (!call || ended) return null;
    const lane = pc.getTransceivers()[2];
    if (!lane) return null;
    const report = await (inbound ? lane.receiver : lane.sender).getStats();
    const direction = inbound ? 'inbound-rtp' : 'outbound-rtp';
    const row = [...report.values()].find((s) => s.type === direction && s.kind === 'video' && s.frameWidth);
    return row
      ? {
          width: row.frameWidth,
          height: row.frameHeight,
          fps: row.framesPerSecond ?? null,
          frames: (inbound ? row.framesDecoded : row.framesEncoded) ?? 0,
          qualityLimitationReason: row.qualityLimitationReason ?? null,
        }
      : null;
  }
  function audioLevel(lane) {
    const sender = senders.get(lane);
    const receiver = sender && pc.getTransceivers().find((value) => value.sender === sender)?.receiver;
    if (!receiver?.getSynchronizationSources || receiver.track.muted) return 0;
    const cutoff = performance.now() - 1000;
    return receiver
      .getSynchronizationSources()
      .reduce(
        (level, source) =>
          source.timestamp >= cutoff && Number.isFinite(source.audioLevel)
            ? Math.max(level, source.audioLevel)
            : level,
        0
      );
  }
  return {
    close,
    publish,
    screenStats,
    audioLevel,
    get files() {
      return files;
    },
    stats: () => pc.getStats(),
    get state() {
      return pc.connectionState;
    },
    get bridgeMode() {
      return bridgeMode;
    },
    bridgeStatus: async () =>
      bridgeMode && bridgeOpened && !ended ? (await grant.mediaBridge.status?.()) || null : null,
    get historyReady() {
      return journal?.ready;
    },
  };
}
