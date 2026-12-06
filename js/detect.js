// Picks maintenance faults out of free text written in a handover.
// Each line or sentence is one candidate. For each, it guesses the area, the exact
// spot ("Treadmill 4"), how urgent it is, and whether it reads like a new fault
// (as opposed to an update such as "contractor booked for tomorrow").
// It's keyword based, so it runs on the phone instantly and costs nothing. The
// person always sees what will be logged, and can untick or correct anything.

// Named places win over equipment words, and the place mentioned first wins
// ("light out in the car park by the main entrance" is the car park).
const PLACES = [
  ['changing_rooms', ['changing room', 'changing rooms', 'changing', 'toilets']],
  ['spa', ['spa', 'sauna', 'steam room', 'jacuzzi', 'hot tub', 'hydro pool', 'relaxation room', 'thermal suite']],
  ['plant_room', ['plant room', 'plantroom', 'boiler room']],
  ['courts', ['court', 'courts', 'tennis', 'padel', 'squash', 'badminton']],
  ['gym_floor', ['gym', 'gym floor', 'studio', 'spin studio', 'weights room']],
  ['pools', ['pool', 'learner pool', 'main pool', 'poolside', 'swimming']],
  ['clubroom', ['clubroom', 'club room', 'cafe', 'café', 'bar', 'kitchen', 'restaurant', 'lounge']],
  ['reception', ['reception', 'front desk', 'foyer']],
  ['outdoor', ['car park', 'carpark', 'outside', 'outdoor', 'garden', 'bin store', 'terrace', 'patio', 'parking']],
];
// If no place is named, equipment gives the area.
const THINGS = [
  ['changing_rooms', ['shower', 'locker', 'wc', 'urinal', 'cubicle', 'hairdryer', 'hair dryer', 'vanity', 'hand dryer']],
  ['spa', ['steam', 'plunge']],
  ['plant_room', ['boiler', 'pump', 'filter', 'ahu', 'air handling', 'compressor', 'chiller', 'dosing', 'calorifier', 'heating', 'hot water', 'water heater']],
  ['courts', ['net post', 'nets', 'net winder']],
  ['gym_floor', ['treadmill', 'cross trainer', 'crosstrainer', 'elliptical', 'bike', 'rower', 'rowing machine', 'stepper', 'dumbbell', 'barbell', 'kettlebell', 'weights', 'cable machine', 'smith machine', 'rig', 'bench', 'spin', 'groupex', 'class']],
  ['pools', ['swim', 'lane', 'pool cover', 'chlorine', 'diving', 'flume', 'slide']],
  ['clubroom', ['coffee', 'fridge', 'dishwasher', 'till']],
  ['reception', ['turnstile', 'gate', 'entrance', 'barrier', 'front door', 'automatic door']],
  ['outdoor', ['path', 'external', 'fence']],
];

function findArea(lower) {
  let best = null;
  for (const [area, words] of PLACES) {
    for (const w of words) {
      const at = lower.search(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
      if (at >= 0 && (!best || at < best.at)) best = { area, at };
    }
  }
  if (best) return best.area;
  return (THINGS.find(([, words]) => words.some((w) => lower.includes(w))) || ['other'])[0];
}

const FAULT_WORDS = [
  'broken', 'not working', "isn't working", 'isnt working', "doesn't work", 'doesnt work', "won't", 'wont ', "can't", 'not turning',
  'faulty', 'fault', 'leak', 'leaking', 'dripping', 'drip', 'blocked', 'clogged', 'stuck', 'jammed', 'damaged', 'damage',
  'cracked', 'crack', 'loose', 'missing', 'flickering', 'out of order', 'out of use', 'tripping', 'tripped', 'noise', 'noisy',
  'grinding', 'squeak', 'rattl', 'error', 'cold', 'no hot water', 'not heating', 'too hot', 'smell', 'needs fixing', 'needs repair',
  'needs replacing', 'needs looking at', 'needs checking', 'repair', 'replace', 'burnt out', 'blown', 'bulb', 'light out', 'lights out',
  'overflowing', 'flooding', 'flooded', 'wobbly', 'wobble', 'torn', 'ripped', 'snapped', 'sticking', 'slipping', 'alarm', 'dead',
  'not draining', 'out of service', 'beeping', 'chirping', 'going off', 'safetykit out', 'safetykit off', 'safetykit down', 'not closing', 'not opening', 'won’t', 'stopped', 'failed', 'failing', 'peeling', 'mould', 'mold', 'hole', 'unsafe', 'hazard',
];

// Reads like an update about something already known, not a new fault.
const UPDATE_WORDS = ['booked', 'fixed', 'repaired', 'resolved', 'sorted', 'completed', 'contractor came', 'engineer came',
  'came out', 'has been', 'now working', 'working again', 'back in use', 'visited', 'replaced', 'chased', 'chasing', 'ordered',
  'awaiting', 'waiting for', 'quote'];

// Routine visits, servicing and testing are updates too ("contractor in to service fire alarm").
// "Out of service" is taken out first so it still counts as a fault.
const UPDATE_RE = /\b(contractor|engineer|technician|electrician|plumber)s? (?:is |was |are |were )?(?:in|on site|onsite|here|attended|attending|booked|coming)\b|\bservic(?:e|ed|ing)\b|\b(?:inspection|inspected|ppm|routine|scheduled|planned|tested|testing|drill|maintenance visit|annual)\b|\b(?:weekly|monthly|annual) test\b|\b\w+ test\b(?! (?:failed|fail))/;

// Safety equipment named in passing. "Fire alarm" or "smoke detector" shouldn't make a line
// urgent on the word "fire" or "smoke", or a fault on the word "alarm". A real fault with them
// still shows ("fire door not closing", "fire alarm panel showing a fault") and is set to High.
const SAFETY_KIT = /\b(?:fire|smoke|heat|co|carbon monoxide) ?(?:alarms?|doors?|exits?|escapes?|extinguishers?|panels?|blankets?|detectors?|heads?|sensors?|marshals?|wardens?|safety|drills?|assembly point|risk assessment|curtains?)\b|\bemergency (?:lights?|lighting|exits?|stop|pull cords?|cords?|alarms?)\b/g;

const URGENT_WORDS = ['urgent', 'asap', 'immediately', 'dangerous', 'danger', 'unsafe', 'hazard', 'flood', 'fire', 'smoke', 'sparking',
  'exposed wire', 'electric shock', 'gas leak', 'smell of gas', 'injur', 'emergency', 'evacuat'];
const HIGH_WORDS = ['out of order', 'out of use', 'out of service', 'closed', 'had to close', 'leak', 'no hot water', 'not heating', 'tripping', 'blocked', 'overflowing',
  'cold showers', 'not working', 'broken'];
const LOW_WORDS = ['minor', 'cosmetic', 'small', 'slight', 'when possible', 'not urgent', 'low priority', 'at some point'];

// "Treadmill 4", "shower 3", "court 6", "locker 112", "lane 2"
const SPOT = /\b(treadmills?|bikes?|rowers?|cross ?trainers?|ellipticals?|steppers?|showers?|lockers?|courts?|lanes?|toilets?|cubicles?|urinals?|machines?|benches|bench|racks?|rigs?|doors?|turnstiles?|sinks?|hand ?dryers?|hair ?dryers?|tvs?|screens?|pumps?|filters?|boilers?|studios?)\s*(?:no\.?\s*|number\s*|#\s*)?(\d{1,4}[a-z]?)\b/i;

const has = (text, words) => words.some((w) => text.includes(w));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function splitCandidates(text) {
  return String(text || '')
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z0-9])/))
    .map((s) => s.replace(/^\s*(?:[-*•–·]|\d+[.)])\s*/, '').trim())
    .filter((s) => s.replace(/[^a-z0-9]/gi, '').length >= 4);
}

export function detectIssues(text) {
  const seen = new Set();
  return splitCandidates(text).map((raw) => {
    const lower = ` ${raw.toLowerCase()} `;
    const key = raw.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
    if (seen.has(key)) return null;
    seen.add(key);

    const area = findArea(lower);
    const spot = raw.match(SPOT);
    const location = spot ? `${cap(spot[1].toLowerCase())} ${spot[2]}` : '';
    const kit = SAFETY_KIT.test(lower);
    SAFETY_KIT.lastIndex = 0;
    const scan = lower.replace(SAFETY_KIT, ' safetykit ').replace(/ {2,}/g, ' ');
    const priority = has(scan, URGENT_WORDS) ? 'urgent'
      : kit ? 'high'
      : has(scan, LOW_WORDS) ? 'low' : has(scan, HIGH_WORDS) ? 'high' : 'medium';
    const isUpdate = has(scan, UPDATE_WORDS) || UPDATE_RE.test(scan.replace(/out of service/g, ''));
    const isFault = (has(scan, FAULT_WORDS) || has(scan, URGENT_WORDS)) && !isUpdate;
    const title = cap(raw.replace(/[.!?]+$/, '').trim()).slice(0, 200);

    return { key, title, area, location, priority, flag: priority === 'urgent', isFault, isUpdate };
  }).filter(Boolean);
}
