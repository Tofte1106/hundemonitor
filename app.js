import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC, ICE_SERVERS } from './config.js';
import { lydNiveau, erGoe, bevaegelse, maaSendeBesked, erGammel, klipNavn, laesKlipNavn } from './logik.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const vis = (id) => document.querySelectorAll('section').forEach((s) => (s.hidden = s.id !== id));
const status = (tekst) => ($('status').textContent = tekst);
const liveStatus = (tekst) => ($('live-status').textContent = tekst);
const LIVE_TEKST = {
  new: 'Live: starter …',
  connecting: 'Live: forbinder …',
  connected: 'Live: forbundet.',
  disconnected: 'Live: forbindelsen er afbrudt. Prøver igen …',
  failed: 'Live: kunne ikke forbinde. Se "Hvis live ikke virker" i vejledningen.',
  closed: 'Live: lukket.',
};
const tidspunkt = (d) => d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });

navigator.serviceWorker?.register('sw.js');

// ---------- Login ----------
$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value, password: $('kode').value });
  if (error) return status('Login fejlede: ' + error.message);
  status('');
  vis('valg');
};
$('log-ud').onclick = async () => { await sb.auth.signOut(); location.reload(); };
const { data: { session } } = await sb.auth.getSession();
vis(session ? 'valg' : 'login');

// ---------- Forbindelse mellem iPad og telefon (privat realtime-kanal) ----------
async function aabnKanal(naarBesked) {
  await sb.realtime.setAuth();
  const ch = sb.channel('hund', { config: { private: true } });
  ch.on('broadcast', { event: 'signal' }, ({ payload }) => naarBesked(payload));
  await new Promise((ok, fejl) => ch.subscribe((s, err) => {
    if (s === 'SUBSCRIBED') ok();
    else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') fejl(err ?? new Error(s));
  }));
  return async (payload) => {
    const svar = await ch.send({ type: 'broadcast', event: 'signal', payload });
    if (svar !== 'ok') liveStatus(`Live: kunne ikke sende signal (${svar}).`);
  };
}

// shortcut: venter på alle netværksveje før svaret sendes (1–3 sek. ekstra), i stedet for at sende dem løbende.
async function faerdigBeskrivelse(pc) {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise((ok) => {
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok());
      setTimeout(ok, 3000);
    });
  }
  return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
}

// ---------- Hundestation (iPad) ----------
let stream;
let igangType = null;
let sidstBesked = 0;

$('start-station').onclick = async () => {
  const lydCtx = new AudioContext(); // skal oprettes og startes direkte i trykket, ellers blokerer Safari lyden
  lydCtx.resume();
  vis('station');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: $('kamera').value, width: 1280, height: 720 },
      audio: true,
    });
  } catch (e) {
    return status('Fik ikke adgang til kamera og mikrofon: ' + e.message);
  }
  $('station-video').srcObject = stream;
  await holdSkaermTaendt();
  startDetektion(lydCtx);

  const forbindelser = new Map();
  try {
    const send = await aabnKanal(async (m) => {
      if (m.type === 'hej') {
        liveStatus('Live: en telefon kobler på …');
        forbindelser.get(m.fra)?.close();
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        forbindelser.set(m.fra, pc);
        pc.onconnectionstatechange = () => {
          liveStatus(LIVE_TEKST[pc.connectionState] ?? '');
          if (['failed', 'closed'].includes(pc.connectionState)) { pc.close(); forbindelser.delete(m.fra); }
        };
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        setTimeout(() => { if (!pc.remoteDescription) { pc.close(); forbindelser.delete(m.fra); } }, 30_000); // telefonen nåede at starte et nyere forsøg
        await pc.setLocalDescription(await pc.createOffer());
        send({ type: 'tilbud', til: m.fra, sdp: await faerdigBeskrivelse(pc) });
      } else if (m.type === 'svar') {
        await forbindelser.get(m.fra)?.setRemoteDescription(m.sdp);
      }
    });
    send({ type: 'klar' });
    status('Overvåger. Klip og beskeder er slået til.');
    liveStatus('Live: klar. Venter på en telefon.');
  } catch (e) {
    liveStatus('Live virker ikke: ' + (e?.message ?? e));
  }
};

async function holdSkaermTaendt() {
  try {
    await navigator.wakeLock.request('screen');
  } catch {
    status('Kunne ikke holde skærmen tændt. Sæt Autolås til "Aldrig" i iPad\'ens indstillinger.');
  }
}
document.addEventListener('visibilitychange', () => {
  if (stream && document.visibilityState === 'visible') holdSkaermTaendt();
});

function startDetektion(lydCtx) {
  // iOS kan sætte lyden på pause, når mikrofonen starter; prøv igen ved ændring og ved tryk på skærmen.
  const vaek = () => { if (lydCtx.state !== 'running') lydCtx.resume(); };
  vaek();
  lydCtx.onstatechange = vaek;
  document.addEventListener('touchend', vaek);

  const analyser = lydCtx.createAnalyser();
  analyser.fftSize = 2048;
  lydCtx.createMediaStreamSource(stream).connect(analyser);
  // Safari måler kun lyd, der løber hele vejen til højttaleren, så den sendes videre med lydstyrke 0.
  const stille = lydCtx.createGain();
  stille.gain.value = 0;
  analyser.connect(stille).connect(lydCtx.destination);
  const lydData = new Uint8Array(analyser.fftSize);
  let lydVindue = [];

  setInterval(() => {
    $('lyd-tip').hidden = lydCtx.state === 'running';
    analyser.getByteTimeDomainData(lydData);
    const niveau = lydNiveau(lydData);
    lydVindue = [...lydVindue, niveau].slice(-10); // det seneste sekund
    // Måleren bruger samme skala som skyderen (0–0,5) og viser det højeste i det seneste sekund, så den er til at aflæse.
    const graense = Number($('lyd-graense').value);
    const top = Math.max(...lydVindue);
    $('lydbar').style.width = `${Math.min(100, (top / 0.5) * 100)}%`;
    $('lydbar').style.background = top > graense ? '#d33' : '#3a3';
    $('lyd-streg').style.left = `${(graense / 0.5) * 100}%`;
    if (erGoe(lydVindue, graense)) {
      lydVindue = [];
      haendelse('goe');
    }
  }, 100);

  const lerred = document.createElement('canvas');
  lerred.width = 64;
  lerred.height = 48;
  const tegn = lerred.getContext('2d', { willReadFrequently: true });
  let forrige = null;
  setInterval(() => {
    tegn.drawImage($('station-video'), 0, 0, 64, 48);
    const billede = tegn.getImageData(0, 0, 64, 48).data;
    if (bevaegelse(forrige, billede, Number($('bev-graense').value))) haendelse('bevaegelse');
    forrige = billede;
  }, 500);
}

// Sender "Hunden gør" til telefonerne og returnerer en læsbar tekst om, hvordan det gik.
async function sendBesked() {
  const { data, error } = await sb.functions.invoke('send-besked', { body: { tid: tidspunkt(new Date()) } });
  if (error) return 'fejlede: ' + ((await error.context?.text?.().catch(() => '')) || error.message);
  if (data.fejl) return 'fejlede: ' + data.fejl;
  return data.telefoner ? `sendt til ${data.sendt} af ${data.telefoner} telefoner` : 'ingen telefoner har slået beskeder til';
}

// iPad'ens gule linje samler sidste klip og sidste besked, så det ene ikke overskriver det andet.
let klipTekst = '';
let beskedTekst = '';
const stationStatus = () => status(['Overvåger.', klipTekst, beskedTekst].filter(Boolean).join(' '));

async function haendelse(type) {
  if (type === 'goe' && maaSendeBesked(sidstBesked, Date.now())) {
    sidstBesked = Date.now();
    const tid = tidspunkt(new Date());
    sendBesked().then((resultat) => { beskedTekst = `Besked kl. ${tid}: ${resultat}.`; stationStatus(); });
  }
  if (igangType) {
    if (type === 'goe') igangType = 'goe'; // gø vinder over bevægelse i klippets navn
    return;
  }
  igangType = type;
  const start = new Date();
  const mime = MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm';
  const optager = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 800_000 });
  const dele = [];
  optager.ondataavailable = (e) => dele.push(e.data);
  optager.onstop = async () => {
    const navn = klipNavn(start, igangType, mime === 'video/mp4' ? 'mp4' : 'webm');
    igangType = null;
    const { error } = await sb.storage.from('klip').upload(navn, new Blob(dele, { type: mime }), { contentType: mime });
    klipTekst = error ? 'Klip kunne ikke gemmes: ' + error.message : `Sidste klip kl. ${tidspunkt(start)}.`;
    stationStatus();
    sletGamleKlip();
  };
  optager.start();
  setTimeout(() => optager.stop(), 15_000);
}

async function sletGamleKlip() {
  const { data } = await sb.storage.from('klip').list('', { limit: 1000 });
  const gamle = (data ?? [])
    .filter((f) => { const k = laesKlipNavn(f.name); return k && erGammel(k.tid, Date.now()); })
    .map((f) => f.name);
  if (gamle.length) await sb.storage.from('klip').remove(gamle);
}

// ---------- Se med (iPhone) ----------
// Midlertidig fejlsøgning af sort skærm efter låsning: skriver tilstanden (ingen billeder eller personlige data) i Supabase-projektets egen log.
// Fjernes, når fejlen er løst.
let sporLinjer = [];
let sporTil = 0;
const sporStart = Date.now();
function spor(tekst) {
  sporTil = Date.now() + 300_000;
  sporLinjer.push(`${Math.round((Date.now() - sporStart) / 100) / 10} ${tekst}`);
}
function startSpor() {
  const lerred = document.createElement('canvas');
  lerred.width = lerred.height = 8;
  const tegn = lerred.getContext('2d', { willReadFrequently: true });
  ['pause', 'playing', 'emptied', 'webkitpresentationmodechanged'].forEach((h) => live.addEventListener(h, () => spor(h)));
  let sidst = Date.now();
  setInterval(() => {
    const hul = Date.now() - sidst;
    sidst = Date.now();
    if (hul > 4000) spor(`frosset ${Math.round(hul / 1000)}s`);
  }, 1000);
  setInterval(async () => {
    if (Date.now() > sporTil) return;
    tegn.drawImage(live, 0, 0, 8, 8);
    const d = tegn.getImageData(0, 0, 8, 8).data;
    const lys = Math.round(d.reduce((a, v, i) => (i % 4 < 3 ? a + v : a), 0) / 192);
    const til = sporTil;
    const spores = live.srcObject?.getVideoTracks()[0];
    spor(`lys=${lys} billeder=${live.getVideoPlaybackQuality?.().totalVideoFrames} pause=${live.paused} klar=${live.readyState} spor=${spores?.readyState}/${spores?.muted} kanal=${sb.realtime.isConnected?.()} ${document.visibilityState} ${live.webkitPresentationMode ?? ''} lydløs=${live.muted} vågen=${!holdVaagen.paused}`);
    sporTil = til;
    const sendes = sporLinjer.slice(-15);
    sporLinjer = [];
    await fetch(`${SUPABASE_URL}/rest/v1/spor?v9=${encodeURIComponent(sendes.join(';'))}`, { headers: { apikey: SUPABASE_KEY } })
      .catch(() => { sporLinjer = [...sendes, ...sporLinjer].slice(-15); });
  }, 5000);
}

let genforbind = null;

$('start-se').onclick = async () => {
  localStorage.setItem('rolle', 'se'); // næste gang åbner telefonen direkte i "Se med"
  vis('se');
  const kanBeskeder = 'serviceWorker' in navigator && 'PushManager' in window;
  $('beskeder').hidden = !kanBeskeder;
  $('beskeder-tip').hidden = kanBeskeder;
  if (kanBeskeder) opdaterBeskedKnap();
  visKlip();
  startSpor();

  let mig; // nyt navn for hvert forsøg, så svar fra et gammelt forsøg ikke blandes sammen med det nye
  let pc = null; // det nyeste forsøg
  let vist = null; // den forbindelse, der er billede fra
  let mangler = true; // true, indtil hundestationen har svaret med et nyt tilbud
  let naeste;
  try {
    const send = await aabnKanal(async (m) => {
      if (m.type === 'klar') { mangler = true; spoerg(); }
      if (m.type !== 'tilbud' || m.til !== mig) return;
      mangler = false;
      liveStatus('Live: fandt hundestationen, forbinder …');
      if (pc !== vist) pc?.close();
      const id = mig;
      const ny = (pc = new RTCPeerConnection({ iceServers: ICE_SERVERS }));
      let billede;
      ny.ontrack = (e) => (billede = e.streams[0]);
      ny.onconnectionstatechange = () => {
        spor('pc ' + ny.connectionState);
        if (pc !== ny) return;
        liveStatus(LIVE_TEKST[ny.connectionState] ?? '');
        if (ny.connectionState === 'connected' && vist !== ny) {
          vist?.close(); // først nu, så det gamle billede bliver stående, til det nye er klar
          vist = ny;
          $('live').srcObject = billede;
          afspil();
        }
        if (ny.connectionState === 'failed' && !mangler) genforbind(); // beskedkanalen er ofte død samtidig, så et nyt "hej" alene får intet svar
      };
      await ny.setRemoteDescription(m.sdp);
      await ny.setLocalDescription(await ny.createAnswer());
      send({ type: 'svar', fra: id, sdp: await faerdigBeskrivelse(ny) });
    });
    // Spørg igen hvert 10. sekund, indtil hundestationen svarer, hvis en besked er gået tabt.
    const spoerg = () => {
      clearTimeout(naeste); // kun ét spørgsmål ad gangen, ellers krydser to svar hinanden
      if (!mangler) return;
      mig = crypto.randomUUID();
      send({ type: 'hej', fra: mig });
      naeste = setTimeout(spoerg, 10_000);
    };
    spoerg();
    // Efter låsning kan iOS stadig melde "connected", selv om billede og beskedkanal er døde. Derfor startes begge altid forfra.
    let sidstForsoeg = 0;
    genforbind = async () => {
      sidstForsoeg = Date.now();
      spor('genforbind');
      mangler = true;
      liveStatus('Live: forbinder igen …');
      await sb.realtime.disconnect();
      sb.realtime.connect();
      spoerg();
    };
    // iOS fortæller ikke altid siden, at telefonen er låst op. Derfor holder den selv øje med, om der stadig kommer nye billeder.
    let sidsteAntal = -1;
    let stille = 0;
    setInterval(async () => {
      if (!vist) return;
      if (live.paused) { spor('var på pause'); afspil(); }
      const lilleVindue = live.webkitPresentationMode === 'picture-in-picture';
      if (lilleVindue && holdVaagen.paused) holdVaagen.play().catch((e) => spor('hold vågen: ' + e.name));
      if (!lilleVindue) holdVaagen.pause();
      let antal = 0;
      (await vist.getStats()).forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'video') antal = s.framesDecoded; });
      stille = antal === sidsteAntal ? stille + 1 : 0;
      sidsteAntal = antal;
      if (stille >= 3 && Date.now() - sidstForsoeg > 15_000) { spor('ingen nye billeder'); genforbind(); }
    }, 1000);
    liveStatus('Live: venter på hundestationen … (er den startet på iPad\'en?)');
  } catch (e) {
    liveStatus('Live: kunne ikke forbinde: ' + (e?.message ?? e));
  }
};

document.addEventListener('visibilitychange', () => {
  spor(document.visibilityState);
  if (document.visibilityState !== 'visible' || !genforbind) return;
  $('live').play().catch(() => {}); // iOS sætter videoen på pause i baggrunden og starter den ikke selv igen
  genforbind();
  visKlip();
});
$('genindlaes').onclick = () => location.reload();
$('genindlaes-station').onclick = () => location.reload();

// iOS fryser websider kort efter, man forlader dem. En video i lille vindue (billede-i-billede) holder siden og live i gang.
const live = $('live');
// Når telefonen låses, stopper iOS appen, medmindre den afspiller lyd, og så er det lille vindue sort bagefter. En lydløs fil holder den i gang.
// shortcut: live bruger også data, mens telefonen er låst med lille vindue åbent. Skal ændres, hvis dataforbruget bliver et problem.
const holdVaagen = new Audio('stille.wav');
holdVaagen.loop = true;
$('pip').hidden = !(live.requestPictureInPicture || live.webkitSetPresentationMode);
$('pip').onclick = async () => {
  try {
    await (live.requestPictureInPicture ? live.requestPictureInPicture() : live.webkitSetPresentationMode('picture-in-picture'));
  } catch (e) {
    status('Lille vindue virker ikke her: ' + e.message);
  }
};
$('skift-rolle').onclick = () => { localStorage.removeItem('rolle'); location.reload(); };

// iOS kan nekte at starte et nyt billede med lyd uden et tryk. Så hellere billede uden lyd end en sort skærm.
function afspil() {
  live.play().catch((e) => {
    if (e.name !== 'NotAllowedError') return;
    live.muted = true;
    $('lyd').textContent = '🔊 Slå lyd til';
    live.play().catch(() => {});
  });
}

$('lyd').onclick = () => {
  $('live').muted = !$('live').muted;
  $('live').play();
  $('lyd').textContent = $('live').muted ? '🔊 Slå lyd til' : '🔇 Slå lyd fra';
};
$('opdater').onclick = () => visKlip();

async function visKlip() {
  const liste = $('klip');
  const { data, error } = await sb.storage.from('klip').list('', { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
  if (error) return (liste.textContent = 'Kunne ikke hente klip: ' + error.message);
  const klip = (data ?? [])
    .map((f) => ({ navn: f.name, ...laesKlipNavn(f.name) }))
    .filter((k) => k.tid && !erGammel(k.tid, Date.now()));
  if (!klip.length) return (liste.textContent = 'Ingen klip det seneste døgn.');
  const { data: links, error: linkFejl } = await sb.storage.from('klip').createSignedUrls(klip.map((k) => k.navn), 3600);
  if (linkFejl) return (liste.textContent = 'Kunne ikke hente klip: ' + linkFejl.message);
  liste.replaceChildren(...klip.map((k, i) => {
    const li = document.createElement('li');
    const d = new Date(k.tid);
    li.textContent = `${d.toLocaleDateString('da-DK', { weekday: 'short' })} kl. ${tidspunkt(d)} – ${k.type === 'goe' ? 'gø' : 'bevægelse'}`;
    const video = document.createElement('video');
    Object.assign(video, { controls: true, preload: 'none', playsInline: true, src: links[i].signedUrl });
    li.append(video);
    return li;
  }));
}

// Knappen viser, om denne telefon allerede får beskeder, og slår dem til eller fra.
async function opdaterBeskedKnap() {
  const abonnement = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  $('beskeder').textContent = abonnement ? '🔕 Slå beskeder fra på denne telefon' : '🔔 Slå beskeder til på denne telefon';
  $('test-besked').hidden = !abonnement;
  return abonnement;
}

$('beskeder').onclick = async () => {
  const reg = await navigator.serviceWorker.ready;
  const eksisterende = await reg.pushManager.getSubscription();
  if (eksisterende) {
    await sb.from('push_abonnementer').delete().eq('endpoint', eksisterende.endpoint);
    await eksisterende.unsubscribe();
    status('Beskeder er slået fra på denne telefon.');
    return opdaterBeskedKnap();
  }
  if ((await Notification.requestPermission()) !== 'granted') return status('Beskeder blev ikke tilladt.');
  const noegle = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const abonnement = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: noegle });
  const { error } = await sb.from('push_abonnementer').upsert({ endpoint: abonnement.endpoint, abonnement: abonnement.toJSON() });
  if (error) {
    await abonnement.unsubscribe(); // så knappen ikke påstår, at beskeder virker
    status('Kunne ikke gemme beskeder: ' + error.message);
  } else {
    status('Beskeder er slået til på denne telefon. Tryk "Send testbesked" for at prøve.');
  }
  opdaterBeskedKnap();
};

$('test-besked').onclick = async () => {
  status('Sender testbesked …');
  status('Testbesked ' + (await sendBesked()) + '.');
};

// Telefonen husker "Se med" og åbner direkte i live.
if (session && localStorage.getItem('rolle') === 'se') $('start-se').click();
