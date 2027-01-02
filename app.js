import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC, ICE_SERVERS } from './config.js';
import { lydNiveau, erGoe, bevaegelse, maaSendeBesked, maaOptage, erGammel, klipNavn, laesKlipNavn } from './logik.js?v=16';

// Biblioteket ligger i vores egen mappe, så siden ikke afhænger af en fremmed server. Det hentes her, så en gammel index.html i telefonens lager også virker.
await new Promise((ok, fejl) => document.head.append(Object.assign(document.createElement('script'), { src: 'supabase.js?v=2.121.0', onload: ok, onerror: fejl })));
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
// Viser én skærm og flytter de to statuslinjer ind på deres plads på den.
const vis = (id) => {
  document.querySelectorAll('section').forEach((s) => (s.hidden = s.id !== id));
  for (const linje of ['status', 'live-status']) document.querySelector(`#${id} [data-plads="${linje}"]`)?.append($(linje));
};
const status = (tekst) => ($('status').textContent = tekst);
const liveStatus = (tekst) => {
  $('live-status').textContent = tekst;
  const erLive = tekst === LIVE_TEKST.connected;
  document.body.dataset.live = erLive ? 'ja' : 'nej';
  $('live-maerke').textContent = erLive ? 'Live' : 'Ikke live';
};
const LIVE_TEKST = {
  new: 'Live: starter …',
  connecting: 'Live: forbinder …',
  connected: 'Live: forbundet.',
  disconnected: 'Live: forbindelsen er afbrudt. Prøver igen …',
  failed: 'Live: kunne ikke forbinde. Se "Hvis live ikke virker" i vejledningen.',
  closed: 'Live: lukket.',
};
const STATION_KLAR = 'Live: klar. Venter på en telefon.';
const tidspunkt = (d) => d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });

navigator.serviceWorker?.register('sw.js');

// Kameraet fylder skærmen, så siderne skæres af. Knappen viser hele billedet, og valget huskes.
const heleBilledet = (til) => document.body.classList.toggle('hele-billedet', til);
heleBilledet(localStorage.getItem('hele-billedet') === 'ja');
document.querySelectorAll('.hele').forEach((knap) => (knap.onclick = () => {
  localStorage.setItem('hele-billedet', heleBilledet() ? 'ja' : 'nej');
}));

// ---------- Login ----------
$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value, password: $('kode').value });
  if (error) return status('Login fejlede: ' + error.message);
  status('');
  vis('valg');
};
$('log-ud').onclick = async () => {
  try { // ellers får telefonen stadig beskeder
    const abonnement = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
    if (abonnement) await Promise.race([slaaBeskederFra(abonnement), new Promise((ok) => setTimeout(ok, 5000))]); // dårligt net må ikke holde på login
  } catch {} // der logges ud under alle omstændigheder
  await sb.auth.signOut({ scope: 'local' });
  location.reload();
};
const { data: { session } } = await sb.auth.getSession();
vis(session ? 'valg' : 'login');

// ---------- Forbindelse mellem iPad og telefon (privat realtime-kanal) ----------
async function aabnKanal(naarBesked) {
  let ch;
  let nyeste = 0; // kun det nyeste forsøg må røre kanalen
  let harVaeretKoblet = false;
  // Lukker forbindelsen og den gamle kanal helt og åbner nye. En gammel kanal kan tro, den stadig er koblet på, og så hører den intet.
  const forfra = async () => {
    const nr = ++nyeste;
    while (nr === nyeste) {
      try {
        if (ch) {
          await sb.realtime.disconnect();
          while (sb.realtime.isDisconnecting()) await new Promise((ok) => setTimeout(ok, 100)); // et andet forsøg kan være i gang med at lukke
          await sb.removeChannel(ch);
        }
        await sb.realtime.setAuth();
        if (nr !== nyeste) return;
        ch = sb.channel('hund', { config: { private: true } });
        ch.on('broadcast', { event: 'signal' }, ({ payload }) => naarBesked(payload));
        await new Promise((ok, fejl) => {
          let koblet = false;
          ch.subscribe((s, err) => {
            if (s === 'SUBSCRIBED') {
              if (harVaeretKoblet) naarBesked({ type: 'genkoblet' });
              koblet = harVaeretKoblet = true;
              ok();
            } else if (!koblet) fejl(err ?? new Error(s));
            else if (s === 'CLOSED' && nr === nyeste) setTimeout(() => nr === nyeste && forfra(), 2000); // serveren lukkede kanalen, og så kobler den ikke selv på igen
          });
        });
        return;
      } catch (e) {
        if (nr !== nyeste) return;
        liveStatus(`Live: kunne ikke forbinde (${e?.message ?? e}). Prøver igen om 10 sekunder …`);
        if (ch) await sb.removeChannel(ch); // ellers prøver den gamle kanal også selv
        await new Promise((ok) => setTimeout(ok, 10_000));
      }
    }
  };
  await forfra();
  const send = async (payload) => {
    const svar = await ch.send({ type: 'broadcast', event: 'signal', payload });
    if (svar !== 'ok') liveStatus(`Live: kunne ikke sende signal (${svar}).`);
  };
  return { send, forfra };
}

// shortcut: venter kort på netværksveje før svaret sendes, i stedet for at sende dem løbende.
// Den offentlige adresse (srflx) er nok, medmindre der er en mellemstation (TURN) i config.js. Så ventes der på den (relay).
const NOK = JSON.stringify(ICE_SERVERS).includes('"turn') ? 'relay' : 'srflx';
async function faerdigBeskrivelse(pc) {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise((ok) => {
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok());
      pc.addEventListener('icecandidate', (e) => e.candidate?.type === NOK && setTimeout(ok, 300));
      setTimeout(ok, 3000);
    });
  }
  return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
}

// ---------- Hundestation (iPad) ----------
let stream;
const forbindelser = new Map();
let igangType = null;
let sidstBesked = 0;
let sidstBevaegelse = 0;

// iPad'en husker kamera og skydere.
for (const id of ['kamera', 'lyd-graense', 'bev-graense']) {
  $(id).value = localStorage.getItem(id) ?? $(id).value;
  $(id).addEventListener('change', () => localStorage.setItem(id, $(id).value));
}

async function hentKamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: $('kamera').value, width: 1280, height: 720, frameRate: 20 },
    audio: true,
  });
  $('station-video').srcObject = stream;
}

$('start-station').onclick = async () => {
  const lydCtx = new AudioContext(); // skal oprettes og startes direkte i trykket, ellers blokerer Safari lyden
  lydCtx.resume();
  vis('station');
  kameraTekst = 'Starter kamera og mikrofon …';
  holdSkaermTaendt(); // også mens der ventes på kameraet
  for (;;) {
    try {
      await hentKamera();
      break;
    } catch (e) {
      // Et nej til kameraet kræver et menneske. Alt andet, fx at en anden app bruger det, går over, så der prøves igen.
      const afvist = e.name === 'NotAllowedError' && document.visibilityState === 'visible';
      kameraTekst = `Fik ikke adgang til kamera og mikrofon (${e.message}).` + (afvist ? ' Tryk Genindlæs, og tillad kamera og mikrofon.' : ' Prøver igen om 10 sekunder …');
      stationStatus();
      if (afvist) return;
      await new Promise((ok) => setTimeout(ok, 10_000));
    }
  }
  kameraTekst = '';
  stationStatus();
  localStorage.setItem('rolle', 'station'); // næste gang starter iPad'en selv
  const skiftMikrofon = startDetektion(lydCtx);

  let send;
  // iOS kan tage kamera eller mikrofon (opkald, Siri, andre apps). Så hentes de igen, og telefonerne kobler på igen.
  let henter = false;
  setInterval(async () => {
    if (henter || document.visibilityState !== 'visible') return;
    if (stream.getTracks().every((t) => t.readyState === 'live' && !t.muted)) return;
    henter = true;
    kameraTekst = 'Kamera eller mikrofon er stoppet. Prøver at starte igen …';
    stationStatus();
    try {
      await hentKamera();
      skiftMikrofon();
      send?.({ type: 'klar' });
      kameraTekst = '';
    } catch (e) {
      kameraTekst = `Kamera eller mikrofon er stoppet (${e.message}). Prøver igen om 10 sekunder …`;
    }
    henter = false;
    stationStatus();
  }, 10_000);

  let nyeste;
  ({ send } = await aabnKanal(async (m) => {
    if (m.type === 'genkoblet') {
      liveStatus(nyeste?.connectionState === 'connected' ? LIVE_TEKST.connected : STATION_KLAR);
    } else if (m.type === 'hej') {
      liveStatus('Live: en telefon kobler på …');
      forbindelser.get(m.fra)?.close();
      const pc = (nyeste = new RTCPeerConnection({ iceServers: ICE_SERVERS }));
      forbindelser.set(m.fra, pc);
      pc.onconnectionstatechange = () => {
        if (pc === nyeste) liveStatus(LIVE_TEKST[pc.connectionState] ?? '');
        if (['failed', 'closed'].includes(pc.connectionState)) { pc.close(); forbindelser.delete(m.fra); }
        visSeere();
      };
      // Loft på 1 Mbit/s (ca. 450 MB i timen), så live ikke tømmer mobildata.
      stream.getTracks().forEach((t) => pc.addTransceiver(t, { streams: [stream], sendEncodings: t.kind === 'video' ? [{ maxBitrate: 1_000_000 }] : [{}] }));
      setTimeout(() => { if (!pc.remoteDescription) { pc.close(); forbindelser.delete(m.fra); } }, 30_000); // telefonen nåede at starte et nyere forsøg
      await pc.setLocalDescription(await pc.createOffer());
      send({ type: 'tilbud', til: m.fra, sdp: await faerdigBeskrivelse(pc) });
    } else if (m.type === 'svar') {
      await forbindelser.get(m.fra)?.setRemoteDescription(m.sdp);
    }
  }));
  send({ type: 'klar' });
  liveStatus(STATION_KLAR);
};

function visSeere() {
  const antal = [...forbindelser.values()].filter((pc) => pc.connectionState === 'connected').length;
  $('seere').hidden = !antal;
  $('seere').textContent = antal === 1 ? '1 telefon ser med' : `${antal} telefoner ser med`;
}

async function holdSkaermTaendt() {
  try {
    await navigator.wakeLock.request('screen');
    skaermTekst = '';
  } catch {
    skaermTekst = 'Kunne ikke holde skærmen tændt. Sæt Autolås til "Aldrig" i iPad\'ens indstillinger.';
  }
  stationStatus();
}
document.addEventListener('visibilitychange', () => {
  if (!$('station').hidden && document.visibilityState === 'visible') holdSkaermTaendt();
});

function startDetektion(lydCtx) {
  // iOS kan sætte lyden på pause, når mikrofonen starter; prøv igen ved ændring og ved tryk på skærmen.
  const vaek = () => { if (lydCtx.state !== 'running') lydCtx.resume(); };
  vaek();
  lydCtx.onstatechange = vaek;
  document.addEventListener('touchend', vaek);

  const analyser = lydCtx.createAnalyser();
  analyser.fftSize = 2048;
  let kilde = lydCtx.createMediaStreamSource(stream);
  kilde.connect(analyser);
  // Safari måler kun lyd, der løber hele vejen til højttaleren, så den sendes videre med lydstyrke 0.
  const stille = lydCtx.createGain();
  stille.gain.value = 0;
  analyser.connect(stille).connect(lydCtx.destination);
  const lydData = new Uint8Array(analyser.fftSize);
  let lydVindue = [];

  setInterval(() => {
    const koerer = lydCtx.state === 'running';
    $('lyd-tip').hidden = koerer;
    if (koerer !== hoererLyd) { hoererLyd = koerer; visMaerke(); }
    analyser.getByteTimeDomainData(lydData);
    const niveau = lydNiveau(lydData);
    lydVindue = [...lydVindue, niveau].slice(-10); // det seneste sekund
    // Måleren bruger samme skala som skyderen (0–0,5) og viser det højeste i det seneste sekund, så den er til at aflæse.
    const graense = Number($('lyd-graense').value);
    const top = Math.max(...lydVindue);
    $('lydbar').style.width = `${Math.min(100, (top / 0.5) * 100)}%`;
    $('lydbar').style.background = top > graense ? 'var(--koral)' : 'var(--mint)';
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

  return () => {
    kilde.disconnect();
    kilde = lydCtx.createMediaStreamSource(stream);
    kilde.connect(analyser);
    vaek();
  };
}

// Sender "Hunden gør" til telefonerne og returnerer en læsbar tekst om, hvordan det gik.
async function sendBesked() {
  const { data, error } = await sb.functions.invoke('send-besked', { body: { tid: tidspunkt(new Date()) } });
  if (error || (data.fejl && !data.sendt)) sidstBesked = 0; // ingen fik beskeden, så næste gø prøver igen
  if (error) return 'fejlede: ' + ((await error.context?.text?.().catch(() => '')) || error.message);
  if (data.fejl) return 'fejlede: ' + data.fejl;
  return data.telefoner ? `sendt til ${data.sendt} af ${data.telefoner} telefoner` : 'ingen telefoner har slået beskeder til';
}

// Fejl, sidste klip og sidste besked har hver sin linje på iPad'en, så det ene ikke overskriver det andet.
let kameraTekst = '';
let skaermTekst = '';
let klipTekst = 'Ingen klip endnu.';
let beskedTekst = 'Ingen beskeder sendt endnu.';
let hoererLyd = true;
function visMaerke(fejl = kameraTekst ? 'Overvåger ikke' : hoererLyd ? '' : 'Hører ikke lyd') {
  $('station-maerke').textContent = fejl || 'Overvåger';
  $('station').dataset.fejl = fejl ? 'ja' : 'nej';
}
function stationStatus() {
  visMaerke();
  status([kameraTekst, skaermTekst].filter(Boolean).join(' '));
  $('klip-linje').textContent = klipTekst;
  $('besked-linje').textContent = beskedTekst;
}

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
  if (!maaOptage(type, sidstBevaegelse, Date.now())) return;
  igangType = type;
  const start = new Date();
  const mime = MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm';
  let optager;
  try {
    optager = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 800_000 });
    optager.start();
    if (type === 'bevaegelse') sidstBevaegelse = start.getTime();
  } catch (e) {
    igangType = null; // ellers bliver der aldrig optaget igen
    klipTekst = 'Klip kunne ikke optages: ' + e.message;
    return stationStatus();
  }
  const dele = [];
  optager.ondataavailable = (e) => dele.push(e.data);
  optager.onstop = async () => {
    const navn = klipNavn(start, igangType, mime === 'video/mp4' ? 'mp4' : 'webm');
    igangType = null;
    const klip = new Blob(dele, { type: mime });
    let error;
    for (let forsoeg = 0; forsoeg < 30; forsoeg++) { // prøver i 5 minutter, hvis nettet er væk
      if (forsoeg) await new Promise((ok) => setTimeout(ok, 10_000));
      ({ error } = await sb.storage.from('klip').upload(navn, klip, { contentType: mime }));
      if (error?.statusCode === '409') error = null; // nåede frem i et tidligere forsøg
      if (!error) break;
    }
    klipTekst = error ? 'Klip kunne ikke gemmes: ' + error.message : `Sidste klip kl. ${tidspunkt(start)}.`;
    stationStatus();
    sletGamleKlip();
  };
  setTimeout(() => optager.state !== 'inactive' && optager.stop(), 15_000);
}

async function sletGamleKlip(data) {
  if (!data) ({ data } = await sb.storage.from('klip').list('', { limit: 1000 }));
  const gamle = (data ?? [])
    .filter((f) => { const k = laesKlipNavn(f.name); return k && erGammel(k.tid, Date.now()); })
    .map((f) => f.name);
  if (gamle.length) await sb.storage.from('klip').remove(gamle);
}

// ---------- Se med (iPhone) ----------
let genforbind = null;

$('start-se').onclick = async () => {
  localStorage.setItem('rolle', 'se'); // næste gang åbner telefonen direkte i "Se med"
  vis('se');
  const kanBeskeder = 'serviceWorker' in navigator && 'PushManager' in window;
  $('beskeder').hidden = !kanBeskeder;
  $('beskeder-tip').hidden = kanBeskeder;
  if (kanBeskeder) opdaterBeskedKnap();
  visKlip();
  setInterval(() => document.visibilityState === 'visible' && visKlip(), 60_000); // så "Gøede sidst" passer

  let mig; // nyt navn for hvert forsøg, så svar fra et gammelt forsøg ikke blandes sammen med det nye
  let pc = null; // det nyeste forsøg
  let vist = null; // den forbindelse, der er billede fra
  let mangler = true; // true, indtil hundestationen har svaret med et nyt tilbud
  let naeste;
  const { send, forfra } = await aabnKanal(async (m) => {
    if (m.type === 'klar') { mangler = true; spoerg(); }
    if (m.type === 'genkoblet') {
      if (mangler) spoerg(); // et svar, der kom, før kanalen var klar, er tabt
      else liveStatus(LIVE_TEKST[pc.connectionState] ?? ''); // live kørte videre imens
    }
    if (m.type !== 'tilbud' || m.til !== mig) return;
    mangler = false;
    liveStatus('Live: fandt hundestationen, forbinder …');
    if (pc !== vist) pc?.close();
    const id = mig;
    const ny = (pc = new RTCPeerConnection({ iceServers: ICE_SERVERS }));
    let billede;
    ny.ontrack = (e) => (billede = e.streams[0]);
    ny.onconnectionstatechange = () => {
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
    mangler = true;
    liveStatus('Live: forbinder igen …');
    await forfra(); // når kanalen er koblet på, kommer "genkoblet", og så spørges der
  };
  // iOS fortæller ikke altid siden, at telefonen er låst op. Derfor holder den selv øje med, om der stadig kommer nye billeder.
  let sidsteAntal = -1;
  let stille = 0;
  setInterval(async () => {
    if (!vist) return;
    if (live.paused && live.webkitPresentationMode !== 'picture-in-picture') afspil();
    let antal = 0;
    (await vist.getStats()).forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'video') antal = s.framesDecoded; });
    stille = antal === sidsteAntal ? stille + 1 : 0;
    sidsteAntal = antal;
    if (stille >= 3 && Date.now() - sidstForsoeg > 15_000) genforbind();
  }, 1000);
  liveStatus('Live: venter på hundestationen … (er den startet på iPad\'en?)');
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !genforbind) return;
  $('live').play().catch(() => {}); // iOS sætter videoen på pause i baggrunden og starter den ikke selv igen
  genforbind();
  visKlip();
});
$('genindlaes').onclick = () => location.reload();
$('genindlaes-station').onclick = () => location.reload();

// iOS fryser websider kort efter, man forlader dem. En video i lille vindue (billede-i-billede) holder siden og live i gang.
const live = $('live');
$('pip').hidden = !(live.requestPictureInPicture || live.webkitSetPresentationMode);
$('pip').onclick = async () => {
  try {
    await (live.requestPictureInPicture ? live.requestPictureInPicture() : live.webkitSetPresentationMode('picture-in-picture'));
  } catch (e) {
    status('Lille vindue virker ikke her: ' + e.message);
  }
};
$('skift-rolle').onclick = $('skift-rolle-station').onclick = () => { localStorage.removeItem('rolle'); location.reload(); };

// iOS kan nekte at starte et nyt billede med lyd uden et tryk. Så hellere billede uden lyd end en sort skærm.
function afspil() {
  live.play().catch((e) => {
    if (e.name !== 'NotAllowedError') return;
    live.muted = true;
    visLydKnap();
    live.play().catch(() => {});
  });
}

function visLydKnap() {
  $('lyd').querySelector('use').setAttribute('href', live.muted ? '#i-lydloes' : '#i-lyd');
  $('lyd').querySelector('span').textContent = live.muted ? 'Slå lyd til' : 'Slå lyd fra';
}
$('lyd').onclick = () => {
  live.muted = !live.muted;
  live.play();
  visLydKnap();
};
$('vis-alle').onclick = () => {
  const alle = $('klip').classList.toggle('alle');
  $('vis-alle').textContent = alle ? 'Vis færre' : 'Vis alle';
  $('vis-alle').setAttribute('aria-expanded', alle);
};

// Kortene genbruges, så et klips billede kun hentes én gang, og først når kortet er på skærmen.
// Højst 24 billeder holdes i hukommelsen ad gangen, så mange klip ikke får iOS til at lukke siden.
const klipKort = new Map();
const hentede = [];
const hentBillede = new IntersectionObserver((kort) => kort.forEach(({ isIntersecting, target }) => {
  if (!isIntersecting) return;
  hentBillede.unobserve(target);
  target.src = target.dataset.src;
  hentede.push(target);
  if (hentede.length <= 24) return;
  const aeldst = hentede.shift();
  aeldst.removeAttribute('src');
  aeldst.load();
  hentBillede.observe(aeldst);
}));

const ikon = (navn) => `<svg class="i" aria-hidden="true"><use href="#i-${navn}"/></svg>`;
const klipTid = (d) => `${d.toDateString() === new Date().toDateString() ? 'I dag' : 'I går'} ${tidspunkt(d)}`;

let henterKlip = false;
async function visKlip() {
  if (henterKlip) return;
  henterKlip = true;
  try { await hentKlip(); } finally { henterKlip = false; }
}

async function hentKlip() {
  const liste = $('klip');
  const besked = (tekst) => {
    const li = document.createElement('li');
    li.className = 'tom';
    li.textContent = tekst;
    liste.replaceChildren(li);
    $('vis-alle').hidden = true;
  };
  const { data, error } = await sb.storage.from('klip').list('', { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
  const fejl = (e) => { if (!liste.querySelector('.kort')) besked('Kunne ikke hente klip: ' + e.message); }; // klip, der allerede vises, bliver stående
  if (error) return fejl(error);
  sletGamleKlip(data); // iPad'en rydder kun op, når den selv gemmer et klip
  const klip = (data ?? [])
    .map((f) => ({ navn: f.name, ...laesKlipNavn(f.name) }))
    .filter((k) => k.tid && !erGammel(k.tid, Date.now()));
  const goe = klip.find((k) => k.type === 'goe');
  $('sidst-goet').textContent = goe ? `Gøede sidst ${klipTid(new Date(goe.tid)).toLowerCase()}` : 'Ingen gø optaget det seneste døgn';
  for (const navn of klipKort.keys()) if (!klip.some((k) => k.navn === navn)) klipKort.delete(navn);
  if (!klip.length) return besked('Ingen klip det seneste døgn.');
  const nye = klip.filter((k) => !klipKort.has(k.navn));
  if (nye.length) {
    const { data: links, error: linkFejl } = await sb.storage.from('klip').createSignedUrls(nye.map((k) => k.navn), 86_400);
    if (linkFejl) return fejl(linkFejl);
    nye.forEach((k, i) => klipKort.set(k.navn, lavKort(k, links[i].signedUrl)));
  }
  const kort = klip.map((k) => klipKort.get(k.navn));
  kort.forEach((li, i) => (li.querySelector('.tid').textContent = klipTid(new Date(klip[i].tid)))); // "I dag" bliver til "I går"
  if (kort.length !== liste.children.length || kort.some((li, i) => li !== liste.children[i])) liste.replaceChildren(...kort);
  $('vis-alle').hidden = kort.length < 3;
}

let lydFoerKlip = false;
function lavKort(k, link) {
  const li = document.createElement('li');
  const type = k.type === 'goe' ? 'Gø' : 'Bevægelse';
  li.innerHTML = `<button class="kort"><span class="ramme"><video muted playsinline preload="metadata"></video><span class="spil">${ikon('spil')}</span></span>
    <span class="type ${k.type}">${ikon(k.type)}${type}</span><span class="tid"></span></button>`;
  const billede = li.querySelector('video');
  billede.dataset.src = link + '#t=0.1'; // iOS viser først et billede, når der er bedt om et tidspunkt
  billede.onerror = () => { if (billede.hasAttribute('src')) klipKort.delete(k.navn); }; // laves igen ved næste hentning
  hentBillede.observe(billede);
  li.querySelector('button').onclick = () => {
    $('klip-titel').textContent = `${type}, ${klipTid(new Date(k.tid)).toLowerCase()}`;
    $('klip-video').src = link;
    $('gem-plads').replaceChildren(gemKnap(k.navn, link));
    lydFoerKlip = !live.muted;
    live.muted = true; // ellers taler live og klippet i munden på hinanden
    $('afspiller').showModal();
    $('klip-video').play().catch(() => {}); // kan altid startes med videoens egen knap
  };
  return li;
}
$('luk-klip').onclick = () => $('afspiller').close();
$('afspiller').onclick = (e) => { if (e.target === $('afspiller')) $('afspiller').close(); }; // tryk ved siden af
$('afspiller').onclose = () => { $('klip-video').removeAttribute('src'); $('klip-video').load(); live.muted = !lydFoerKlip; afspil(); };

// Åbner telefonens delemenu, hvor "Arkiver video" lægger klippet i Fotos.
function gemKnap(navn, link) {
  const knap = document.createElement('button');
  const tekst = 'Gem på telefonen';
  knap.textContent = tekst;
  knap.hidden = !navigator.canShare;
  let fil;
  knap.onclick = async () => {
    knap.disabled = true;
    try {
      if (!fil) {
        knap.textContent = 'Henter …';
        const svar = await fetch(link);
        if (!svar.ok) throw new Error('klippet kunne ikke hentes');
        const indhold = await svar.blob();
        fil = new File([indhold], navn, { type: indhold.type });
      }
      await navigator.share({ files: [fil] });
      knap.textContent = tekst;
    } catch (e) {
      if (e.name === 'AbortError') knap.textContent = tekst; // brugeren lukkede menuen
      else if (e.name === 'NotAllowedError') knap.textContent = 'Klar. Tryk igen for at gemme'; // iOS kræver et nyt tryk, hvis hentningen tog lang tid
      else knap.textContent = 'Kunne ikke gemme. Prøv igen';
    } finally {
      knap.disabled = false;
    }
  };
  return knap;
}

// Knappen viser, om denne telefon allerede får beskeder, og slår dem til eller fra.
async function opdaterBeskedKnap() {
  const abonnement = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  $('beskeder').setAttribute('aria-checked', !!abonnement);
  $('test-besked').hidden = !abonnement;
  return abonnement;
}

async function slaaBeskederFra(abonnement) {
  await abonnement.unsubscribe(); // først, for det virker også uden net. Serveren fjerner selv en efterladt række ved næste besked.
  await sb.from('push_abonnementer').delete().eq('endpoint', abonnement.endpoint);
}

const beskedSvar = (tekst) => ($('besked-svar').textContent = tekst); // står lige ved knapperne
$('beskeder').onclick = async () => {
  const reg = await navigator.serviceWorker.ready;
  const eksisterende = await reg.pushManager.getSubscription();
  if (eksisterende) {
    await slaaBeskederFra(eksisterende);
    beskedSvar('Beskeder er slået fra på denne telefon.');
    return opdaterBeskedKnap();
  }
  if ((await Notification.requestPermission()) !== 'granted') return beskedSvar('Beskeder blev ikke tilladt.');
  const noegle = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const abonnement = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: noegle });
  const { error } = await sb.from('push_abonnementer').upsert({ endpoint: abonnement.endpoint, abonnement: abonnement.toJSON() });
  if (error) {
    await abonnement.unsubscribe(); // så knappen ikke påstår, at beskeder virker
    beskedSvar('Kunne ikke gemme beskeder: ' + error.message);
  } else {
    beskedSvar('Beskeder er slået til på denne telefon. Tryk "Send testbesked" for at prøve.');
  }
  opdaterBeskedKnap();
};

$('test-besked').onclick = async () => {
  beskedSvar('Sender testbesked …');
  beskedSvar('Testbesked ' + (await sendBesked()) + '.');
};

// Telefonen åbner direkte i live, og iPad'en starter selv overvågningen, hvis siden er blevet genindlæst.
const rolle = localStorage.getItem('rolle');
if (session && rolle) $(rolle === 'se' ? 'start-se' : 'start-station').click();
