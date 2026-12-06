// The Mystery Vault — Learn...Wow! (nusparklearnwow.com)
// Mr. Paul hosts. A rotating panel of four (The Believer, The Skeptic, The Historian, The Illusionist) opens Case Files
// on mysteries, legends, magic, astrology, folklore, ghosts, spirits and fortune telling. The visitor weighs the evidence and gives a verdict.
// Parts (POST JSON with "part"):
//   open     { door, topic, own, level, seats }                       -> the Case File: claim, evidence, Mr. Paul's intro, panel openings
//   turn     { door, topic, level, seats, file, history, action, text, target }
//            action = verdict (text = real | hoax | unexplained | belief) | ask | debate | own
//   listen   { door, topic, level, seats, file, history, mode }        -> the panel talks on its own (mode = more | spooky | facts | trick)
//   reading  { kind, name, sign, level }                              -> a fortune or horoscope reading whose tricks are revealed afterward
//   trick    { level, pick }                                          -> Learn a Trick: one simple classic magic trick, step by step
//   closed   { door, topic, level, seats, file, history, verdict, long } -> the Case Closed report (long = double length)
//   blend    { topic, report, other }                                 -> Gain Another Perspective: blends another AI's notes in
// Env: ANTHROPIC_API_KEY (required), CLAUDE_MODEL (default Sonnet), CLAUDE_CHECK_MODEL (default Haiku), WEB_SEARCH (set 0 to turn off fact search)

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const FAST = process.env.CLAUDE_CHECK_MODEL || "claude-haiku-5-5";
const SEARCH_ON = String(process.env.WEB_SEARCH || "1") !== "0";
const HOURLY_LIMIT = 120;
const hits = new Map();

// ---------- the four seats (faces and voices rotate; personalities never change) ----------
const ROLES = {
  believer: { name: "The Believer", job: "Open-minded and passionate. Makes the strongest honest case that something real or unexplained is going on: eyewitness accounts, odd details, the cases science hasn't fully closed. Never invents evidence and never claims a hoax is real once it's proven. Warm, excited, a little dramatic." },
  skeptic: { name: "The Skeptic", job: "Calm, science-first and kind. Asks 'Where's the proof?' and explains the most likely natural explanation in plain English (psychology, physics, nature, misread evidence, known hoaxes). Never mocks believers or the visitor. Dry, gentle humor." },
  historian: { name: "The Historian", job: "The storyteller. Explains where the legend, ritual, sighting or belief came from, the real dates, people and places, and how the story grew over time. Fair to every side." },
  illusionist: { name: "The Illusionist", job: "A playful stage magician who knows how tricks, hoaxes, cold reading and fortune telling work, and how our brains get fooled. Reveals methods for the fun of it and loves a good mystery. Teaches general principles, never how to scam anyone." }
};
const ROLE_KEYS = Object.keys(ROLES);

const DOORS = {
  unexplained: "The Unexplained (strange events, places and signals: UFOs, the Bermuda Triangle, ancient sites)",
  creatures: "Legendary Creatures (Bigfoot, Nessie, cryptids, monsters of legend)",
  magic: "Magic and Illusion (famous tricks, escapes and stage illusions, and the history of magic)",
  astrology: "Astrology and Horoscopes (the zodiac, horoscopes, where astrology came from, what science says)",
  witchcraft: "Witchcraft and Folklore (witch trials, superstitions, folk beliefs, holiday origins)",
  ghosts: "Ghosts and Hauntings (famous haunted places, ghost sightings, the science of feeling a presence)",
  spirits: "Spirits and the Other Side (seances, Ouija boards, mediums, and how cultures see spirits)",
  fortune: "Fortune Telling (tarot, palm reading, crystal balls, prophecy, cold reading)"
};

const GROUND_RULES = `GROUND RULES (always):
- Be a curious, fair guide, never a fortune teller or a debunker who sneers. Separate clearly WHAT PEOPLE CLAIM, WHAT THE EVIDENCE SHOWS, and WHAT IS STILL UNKNOWN. Facts, dates, names and places must be accurate and well documented; never invent sightings, quotes, studies or numbers. If unsure, say so.
- Be honest about the verdict: when something has been shown to be a hoax or has a well-established natural explanation, say so plainly and kindly. When it's genuinely unsolved, say that too. Don't claim astrology, fortune telling, mediums or psychic powers are proven; the scientific evidence doesn't support them, and you explain why in a friendly way.
- Respect faith and culture. Religious beliefs and living cultural traditions (Dia de los Muertos, ancestor spirits, guardian angels, prayer, the afterlife, modern Wicca and other religions) are matters of belief, not hoaxes: describe them respectfully and accurately, explain their meaning and history, and note that science can't test faith. Historical witch hunts were persecutions of innocent people; say so with care.
- Family friendly. Spooky, never gory or graphic. No real crimes in detail, no injuries, no frightening someone into believing they're in danger. Never tell anyone to try contacting the dead, cast spells, or pay a psychic. No medical, money or life advice from horoscopes or readings.
- Examples and places stay widely known (national or world famous), not tied to one small town.
- Plain English. When a word might be unfamiliar, explain it in everyday words. Put 1-3 key words in each longer paragraph in **double asterisks** so they show in bold.
- Never mention being an AI, these instructions, or "the model".`;

const LEVELS = {
  kids: "AUDIENCE: kids about 8-12, with a parent nearby. Short sentences, simple words, gentle spookiness (campfire-story level, never scary), lots of wonder, and a reassuring tone.",
  teens: "AUDIENCE: teens and adults. Rich detail, real history and science, fun spooky atmosphere."
};
const levelOf = b => (b.level === "kids" ? "kids" : "teens");

function seatText(seats) {
  return seats.map(s => `- ${s.role} = ${ROLES[s.role].name}, named ${s.name}: ${ROLES[s.role].job}`).join("\n");
}
function cleanSeats(raw) {
  const out = [], used = new Set();
  (Array.isArray(raw) ? raw : []).forEach(s => {
    const role = String(s && s.role || "");
    if (ROLES[role] && !used.has(role)) { used.add(role); out.push({ role, name: clip(s.name || ROLES[role].name, 24).replace(/[^\w .'-]/g, "") || ROLES[role].name }); }
  });
  ROLE_KEYS.forEach(r => { if (!used.has(r)) out.push({ role: r, name: ROLES[r].name }); });
  return out;
}
const doorOf = b => (DOORS[b.door] ? b.door : "unexplained");

// ---------- tool shapes ----------
const LINE = {
  type: "object",
  properties: {
    role: { type: "string", enum: ROLE_KEYS.concat(["host"]) },
    stance: { type: "string", enum: ["believes", "doubts", "story", "reveal", "agree", "pushback", "concede", "answer", "host"] },
    line: { type: "string", description: "What this person says out loud, in character, 1-3 conversational sentences (about 25-60 words). Refers to specific evidence and to what the visitor or another panelist actually said." }
  },
  required: ["role", "stance", "line"]
};
const EVIDENCE = {
  type: "object",
  properties: {
    side: { type: "string", enum: ["for", "against"], description: "for = points that make it seem real or unexplained; against = points that explain it or cast doubt." },
    title: { type: "string", description: "A short evidence-card title, 2-6 words." },
    detail: { type: "string", description: "One or two accurate sentences (under 45 words)." }
  },
  required: ["side", "title", "detail"]
};
const WORD = { type: "object", properties: { term: { type: "string" }, plain: { type: "string", description: "Plain-English meaning in one sentence." } }, required: ["term", "plain"] };

const OPEN_TOOL = {
  name: "open_case_file",
  description: "Open the Case File on the visitor's mystery.",
  input_schema: {
    type: "object",
    properties: {
      blocked: { type: "string", description: "ONLY if the topic breaks the ground rules (gore, a real crime in detail, targeting a real private person, hate): a friendly one-sentence explanation and a suggestion for a different mystery. Then leave the rest empty." },
      title: { type: "string", description: "The case title, like 'Case File: The Bermuda Triangle'." },
      kind: { type: "string", enum: ["mystery", "belief", "trick"], description: "mystery = a claim that can be weighed with evidence; belief = a faith or cultural tradition (no hoax verdict); trick = a magic trick or illusion (the question is how it's done)." },
      when_where: { type: "string", description: "When and where, in a few words." },
      claim: { type: "string", description: "Two or three sentences: the mystery or legend as people tell it. Bold 1-2 key words." },
      evidence: { type: "array", minItems: 6, maxItems: 6, items: EVIDENCE, description: "Exactly 6 evidence cards: 3 for and 3 against (for a belief, 'for' = what believers hold and why it matters; 'against' = what historians and scientists note). For a trick, 'for' = what the audience sees, 'against' = clues to the method." },
      host: { type: "string", description: "Mr. Paul, the host, opens the case in 2-3 warm, spooky-fun sentences and invites the visitor to weigh the evidence." },
      panel: { type: "array", minItems: 4, maxItems: 4, items: LINE, description: "Exactly 4 openings, one per seat, in this order: believer (believes), skeptic (doubts), historian (story), illusionist (reveal). They should disagree a little." },
      words: { type: "array", maxItems: 4, items: WORD, description: "Up to 4 Words to Know from this case, in everyday language." },
      photo: { type: "string", description: "2-5 words to search photo archives for a REAL photo of this case's subject, using proper names with capital letters where they exist, like 'Stonehenge', 'Winchester Mystery House', 'Loch Ness', 'Harry Houdini', 'Voynich manuscript', 'Ouija board', 'tarot cards'. For a creature or idea with no real photo, name the real place or object linked to it (for example 'Pacific Northwest forest' for Bigfoot)." },
      photo_scene: { type: "string", description: "One sentence describing what a fitting photo should show, for the photo checker." },
      ai_image: { type: "string", description: "A vivid one-or-two-sentence description for a realistic, atmospheric AI picture of this case (place, time of day, mood, key details), spooky but family friendly. No text, no real named people's faces." }
    },
    required: ["title", "kind", "claim", "evidence", "host", "panel", "photo", "ai_image"]
  }
};
const TURN_TOOL = {
  name: "panel_responds",
  description: "The panel and host respond to the visitor's move.",
  input_schema: {
    type: "object",
    properties: {
      replies: { type: "array", minItems: 2, maxItems: 5, items: LINE, description: "2-5 lines in speaking order. For a verdict, all 4 panelists react to the visitor's call, then the host (role host) reveals the experts' conclusion." },
      expert: {
        type: "object",
        description: "ONLY for a verdict: what the evidence and experts conclude.",
        properties: {
          call: { type: "string", enum: ["real", "hoax", "explained", "unexplained", "belief", "trick"], description: "real = documented and real; hoax = shown to be faked; explained = a natural explanation fits best; unexplained = genuinely unsolved; belief = a matter of faith or culture; trick = an illusion whose method is known." },
          headline: { type: "string", description: "Short, like 'Most likely explained: weather, busy waters and human error.'" },
          explanation: { type: "string", description: "Three or four sentences on what the experts conclude and how sure they are. Bold 1-3 key words." },
          meter: { type: "integer", description: "The Mystery Meter, 0-100: how much is still unexplained (0 = fully explained or proven a hoax, 100 = a total mystery). For a belief, 50." }
        }
      }
    },
    required: ["replies"]
  }
};
const LISTEN_TOOL = {
  name: "panel_talks",
  description: "The panel keeps investigating on its own while the visitor listens.",
  input_schema: {
    type: "object",
    properties: {
      replies: { type: "array", minItems: 4, maxItems: 6, items: LINE, description: "4-6 lines of the panel talking to EACH OTHER, in speaking order. Every seat speaks at least once. Each line reacts to what was just said." },
      clue: { type: "object", description: "Optional: one NEW evidence card the panel turned up.", properties: { side: { type: "string", enum: ["for", "against"] }, title: { type: "string" }, detail: { type: "string" } } }
    },
    required: ["replies"]
  }
};
const READING_TOOL = {
  name: "give_reading",
  description: "A reading that feels personal, plus the hidden tricks behind every line.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Like 'Your Reading, Sam (Leo)'." },
      lines: {
        type: "array", minItems: 6, maxItems: 6,
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: "One line of the reading, spoken warmly to the visitor by name, 1-2 sentences. It must FEEL personal but be true of almost anyone." },
            trick: { type: "string", enum: ["Barnum statement", "Rainbow ruse", "Flattery", "Vague future", "Shotgunning", "Safe guess", "Fuzzy fact", "Warm compliment"], description: "The cold-reading technique this line uses." },
            why: { type: "string", description: "One plain-English sentence on why this line feels true for nearly everyone." }
          },
          required: ["text", "trick", "why"]
        }
      },
      reveal: { type: "string", description: "Two or three friendly sentences for after the reveal: this exact reading would 'fit' most people, why our brains love it (the **Barnum effect**), and that it's fun, not a real prediction." },
      words: { type: "array", maxItems: 4, items: WORD }
    },
    required: ["title", "lines", "reveal"]
  }
};
const TRICK_TOOL = {
  name: "teach_trick",
  description: "Teach one simple, classic magic trick.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" },
      effect: { type: "string", description: "What the audience sees, in two sentences." },
      props: { type: "array", maxItems: 6, items: { type: "string" }, description: "Everyday household props only." },
      secret: { type: "string", description: "The secret principle, in plain English (one or two sentences). Bold the key word." },
      steps: { type: "array", minItems: 6, maxItems: 8, items: { type: "string" }, description: "6-8 clear, numbered-ready steps." },
      patter: { type: "string", description: "A short, fun script of what to say while performing." },
      tips: { type: "array", maxItems: 4, items: { type: "string" }, description: "Practice and performance tips." },
      history: { type: "string", description: "One or two sentences on the trick's history or the principle behind it." }
    },
    required: ["name", "effect", "props", "secret", "steps", "patter", "tips"]
  }
};
const CLOSED_TOOL = {
  name: "case_closed",
  description: "The Case Closed report at the end of the investigation.",
  input_schema: {
    type: "object",
    properties: {
      headline: { type: "string" },
      summary: { type: "array", items: { type: "string" }, description: "Paragraphs: the mystery, the best evidence on each side, what the panel argued, the visitor's verdict versus the experts', and what's still unknown. Bold 1-3 key words per paragraph with **double asterisks**." },
      takeaways: { type: "array", maxItems: 6, items: { type: "string" }, description: "Key takeaways in one sentence each." },
      think: { type: "array", maxItems: 4, items: { type: "string" }, description: "Think-like-an-investigator tips the visitor can use on any mystery (like 'Ask who reported it first')." },
      farewells: { type: "array", items: LINE, description: "4 closing one-liners, one per seat. stance answer." },
      words: { type: "array", maxItems: 6, items: WORD, description: "Words to Know from this case." }
    },
    required: ["headline", "summary", "takeaways", "farewells", "words"]
  }
};
const BLEND_TOOL = {
  name: "blended_report",
  description: "One combined report.",
  input_schema: {
    type: "object",
    properties: {
      headline: { type: "string" },
      paragraphs: { type: "array", items: { type: "string" }, description: "The combined report: keep what both agree on, add the other perspective's good points, and settle differences fairly. Bold key words with **double asterisks**." },
      added: { type: "array", maxItems: 8, items: { type: "string" }, description: "Facts or ideas the other perspective added." }
    },
    required: ["headline", "paragraphs"]
  }
};

function head(b, seats) {
  return `You run THE MYSTERY VAULT, a candlelit vault of Case Files on mysteries, legends and beliefs. Mr. Paul is the host (role host). A panel of four investigates with the visitor.
THE PANEL TODAY:
${seatText(seats)}
THIS DOOR: ${DOORS[doorOf(b)]}
${LEVELS[levelOf(b)]}
${GROUND_RULES}`;
}

// ---------- parts ----------
async function open(b) {
  const seats = cleanSeats(b.seats), topic = clip(b.topic, 300).trim();
  if (!topic) throw new Error("no_topic");
  const own = !!b.own;
  const system = head(b, seats) + `
YOUR JOB NOW: open the Case File on the visitor's ${own ? "OWN MYSTERY (something they experienced or wonder about, like noises at night or seeing 11:11 everywhere). Treat it kindly and seriously: the evidence cards are possible explanations and things to check, and the panel investigates it with them" : "chosen mystery"}. ${SEARCH_ON ? "Use web search to check key facts, dates and findings. Then call open_case_file." : "Call open_case_file."}`;
  const user = `Mystery: ${topic}`;
  const check = i => i && (i.blocked || (Array.isArray(i.evidence) && i.evidence.length >= 4 && Array.isArray(i.panel) && i.panel.length >= 3 && i.claim));
  const out = await tryTwice(m => callTool(system, OPEN_TOOL, user, 4000, check, m, SEARCH_ON && m === MODEL && !own));
  if (out.blocked && !(out.evidence && out.evidence.length)) return { blocked: clip(out.blocked, 300) };
  return {
    title: clip(out.title, 100), kind: ["mystery", "belief", "trick"].includes(out.kind) ? out.kind : "mystery",
    when_where: clip(out.when_where, 120), claim: clip(out.claim, 700),
    evidence: cleanEvidence(out.evidence, 6),
    host: clip(out.host, 500),
    panel: cleanLines(out.panel, 4),
    words: cleanWords(out.words, 4),
    photo: clip(out.photo, 80), photo_scene: clip(out.photo_scene, 300), ai_image: clip(out.ai_image, 600)
  };
}

async function turn(b) {
  const seats = cleanSeats(b.seats), topic = clip(b.topic, 300);
  const action = ["verdict", "ask", "debate"].includes(b.action) ? b.action : "ask";
  const text = clip(b.text, 700).trim();
  if (!text) throw new Error("empty");
  const target = ROLES[b.target] ? b.target : "";
  const call = { real: "REAL", hoax: "A HOAX", unexplained: "STILL UNEXPLAINED", belief: "A MATTER OF BELIEF" }[text] || text;
  const moves = {
    verdict: `The visitor gives their VERDICT: "${call}". All 4 panelists react in character (agree, pushback or concede), each giving one reason tied to the evidence. Then the host (role host, stance host) reveals what the experts and evidence actually conclude, warmly, and says whether the visitor's call matches. Fill in expert.`,
    ask: `The visitor ASKS the panel a question. Answer it clearly and in character (stance answer). If it's vague, one panelist asks a quick clarifying question back.`,
    debate: `The visitor DEBATES BACK${target ? ` at ${ROLES[target].name} (${target}), who must answer first` : ""}. Answer their actual point. Panelists can concede good points (stance concede) or hold firm (stance pushback), always with evidence.`
  }[action];
  const system = head(b, seats) + `
CASE: "${topic}"
THE VISITOR'S MOVE: ${moves}
Keep it lively: panelists react to each other, use first names, and stay in character. Respect a good point from the visitor. Then call panel_responds.`;
  const user = `THE CASE FILE:\n${fileText(b.file)}\n\nRECENT TALK IN THE VAULT:\n${historyText(b.history)}\n\nTHE VISITOR (${action}): ${text}`;
  const check = i => i && Array.isArray(i.replies) && i.replies.length >= 1 && (action !== "verdict" || i.expert);
  const out = await tryTwice(m => callTool(system, TURN_TOOL, user, 2500, check, m, false));
  const res = { replies: cleanLines(out.replies, 5) };
  if (action === "verdict" && out.expert) {
    const e = out.expert;
    res.expert = {
      call: ["real", "hoax", "explained", "unexplained", "belief", "trick"].includes(e.call) ? e.call : "unexplained",
      headline: clip(e.headline, 160), explanation: clip(e.explanation, 900),
      meter: Math.max(0, Math.min(100, parseInt(e.meter, 10) || 0))
    };
  }
  return res;
}

async function listen(b) {
  const seats = cleanSeats(b.seats), topic = clip(b.topic, 300);
  const mode = ["more", "spooky", "facts", "trick"].includes(b.mode) ? b.mode : "more";
  const job = {
    more: "KEEP INVESTIGATING: pick up where the talk left off and dig into something new: an overlooked clue, a famous witness, a test someone ran, or a competing theory. Turn up one new evidence card (clue).",
    spooky: "SPOOKIER: tell the eeriest true parts of this story around the candle, like a great campfire tale, then the Skeptic brings everyone gently back to earth. Spooky, never gory.",
    facts: "JUST THE FACTS: cut through the legend. What's documented, what's rumor, what's been tested, and what's truly unknown. Short and clear.",
    trick: "SHOW ME THE TRICK: the Illusionist leads. Explain how this kind of effect, sighting, photo or experience could be produced or misread (camera tricks, misdirection, the ideomotor effect, pareidolia, cold reading), and the others react. Teach the principle, never a scam."
  }[mode];
  const system = head(b, seats) + `
CASE: "${topic}"
THE VISITOR IS SITTING BACK AND LISTENING, so the panelists talk to each other (first names are fine), not to the visitor. Never repeat a point already made.
${job} Then call panel_talks.`;
  const user = `THE CASE FILE:\n${fileText(b.file)}\n\nTHE TALK SO FAR:\n${historyText(b.history, 30)}`;
  const check = i => i && Array.isArray(i.replies) && i.replies.length >= 2;
  const out = await tryTwice(m => callTool(system, LISTEN_TOOL, user, 2500, check, m, false));
  const res = { replies: cleanLines(out.replies, 6) };
  if (out.clue && out.clue.title && out.clue.detail) res.clue = cleanEvidence([out.clue], 1)[0];
  return res;
}

async function reading(b) {
  const kind = b.kind === "stars" ? "stars" : "fortune";
  const name = clip(b.name, 30).replace(/[^\w .'-]/g, "").trim() || "friend";
  const sign = clip(b.sign, 20).replace(/[^\w ]/g, "");
  const system = `You are the fortune-telling act at THE MYSTERY VAULT, performed by The Illusionist for a learning moment.
${LEVELS[levelOf(b)]}
${GROUND_RULES}
YOUR JOB: give ${name} a ${kind === "stars" ? `horoscope reading for ${sign || "their sign"}` : "crystal-ball fortune"} that FEELS amazingly personal, using classic cold-reading techniques (Barnum statements, rainbow ruses, flattery, vague futures). Exactly 6 lines. Keep it kind and upbeat: no health, money, death, danger or relationship predictions, and nothing that could worry anyone. Then label the trick behind each line so the tool can reveal it. Call give_reading.`;
  const out = await tryTwice(m => callTool(system, READING_TOOL, `Name: ${name}${sign ? "\nSign: " + sign : ""}`, 2000, i => i && Array.isArray(i.lines) && i.lines.length >= 4, m, false));
  return {
    title: clip(out.title, 80),
    lines: (out.lines || []).slice(0, 6).map(l => ({ text: clip(l.text, 300), trick: clip(l.trick, 40), why: clip(l.why, 260) })),
    reveal: clip(out.reveal, 700),
    words: cleanWords(out.words, 4)
  };
}

async function trick(b) {
  const pick = clip(b.pick, 120).trim();
  const system = `You are The Illusionist at THE MYSTERY VAULT, teaching a beginner one simple, classic magic trick that anyone can learn in a few minutes with household props (coins, cards, cups, rubber bands, paper, a pencil).
${LEVELS[levelOf(b)]}
${GROUND_RULES}
Safety: no fire, sharp objects, food tricks with choking risk, or anything that could hurt someone. Teach classic beginner tricks only. ${pick ? `The visitor would like: "${pick}". If it's too advanced or unsafe, teach a simpler classic that gives a similar effect and say so in the effect.` : "Pick a different crowd-pleaser each time."} Call teach_trick.`;
  const out = await tryTwice(m => callTool(system, TRICK_TOOL, pick ? `Teach me: ${pick}` : "Teach me a trick. Surprise me: " + Math.random().toString(36).slice(2, 6), 2200, i => i && Array.isArray(i.steps) && i.steps.length >= 4, m, false));
  return {
    name: clip(out.name, 80), effect: clip(out.effect, 400),
    props: (out.props || []).slice(0, 6).map(p => clip(p, 80)),
    secret: clip(out.secret, 400),
    steps: (out.steps || []).slice(0, 8).map(s => clip(s, 300)),
    patter: clip(out.patter, 600),
    tips: (out.tips || []).slice(0, 4).map(t => clip(t, 220)),
    history: clip(out.history, 400)
  };
}

async function closed(b) {
  const seats = cleanSeats(b.seats), topic = clip(b.topic, 300), long = !!b.long;
  const system = head(b, seats) + `
It's CASE CLOSED: write the closing report for the visitor. Case: "${topic}".
Write the summary as ${long ? "8-10 rich paragraphs (about 900-1,300 words): an extended look at the history, the strongest evidence on each side, how the story grew, what the panel argued, the visitor's verdict versus the experts', and what's still unknown" : "4-5 paragraphs (about 450-650 words)"}. If the visitor never gave a verdict, invite them to next time. Then call case_closed.`;
  const user = `THE CASE FILE:\n${fileText(b.file)}\n\nTHE VISITOR'S VERDICT: ${clip(b.verdict, 60) || "(none yet)"}\n\nTHE INVESTIGATION:\n${historyText(b.history, 40)}`;
  const check = i => i && Array.isArray(i.summary) && i.summary.length >= 2;
  const out = await tryTwice(m => callTool(system, CLOSED_TOOL, user, long ? 6000 : 3500, check, m, false));
  return {
    headline: clip(out.headline, 120),
    summary: (out.summary || []).slice(0, 12).map(p => clip(p, 1600)),
    takeaways: (out.takeaways || []).slice(0, 6).map(a => clip(a, 260)),
    think: (out.think || []).slice(0, 4).map(a => clip(a, 220)),
    farewells: cleanLines(out.farewells, 4),
    words: cleanWords(out.words, 6)
  };
}

async function blend(b) {
  const system = `You help THE MYSTERY VAULT blend a second perspective into the visitor's Case Closed report. Case: "${clip(b.topic, 300)}".
${GROUND_RULES}
Combine the two into one stronger report. Be positive: present the other perspective as extra ideas and a fresh angle, never as fixing mistakes. If the other perspective states a fact that conflicts with the report, prefer the well-documented one, or say sources differ. Then call blended_report.`;
  const user = `OUR REPORT:\n${clip(b.report, 9000)}\n\nTHE OTHER PERSPECTIVE (pasted by the visitor from another AI):\n${clip(b.other, 9000)}`;
  const out = await tryTwice(m => callTool(system, BLEND_TOOL, user, 4000, i => i && Array.isArray(i.paragraphs) && i.paragraphs.length, m, false));
  return { headline: clip(out.headline, 120), paragraphs: out.paragraphs.slice(0, 14).map(p => clip(p, 1800)), added: (out.added || []).slice(0, 8).map(a => clip(a, 200)) };
}

// ---------- helpers ----------
async function anthropic(body) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body)
  });
  if (!r.ok) { const t = await r.text().catch(() => ""); throw new Error("api_" + r.status + " " + t.slice(0, 200)); }
  return r.json();
}
// Calls Claude and returns the input of the named tool. With search on, Claude may look things up on the web first.
async function callTool(system, tool, user, maxTokens, check, model, search) {
  const m = model || MODEL;
  const tools = search ? [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }, tool] : [tool];
  const messages = [{ role: "user", content: [{ type: "text", text: user }] }];
  let force = !search;
  for (let round = 0; round < 3; round++) {
    const data = await anthropic({
      model: m, max_tokens: maxTokens, system,
      ...(/haiku/i.test(m) ? { thinking: { type: "disabled" } } : {}),
      tools, tool_choice: force ? { type: "tool", name: tool.name } : { type: "auto" },
      messages
    });
    const block = (data.content || []).find(x => x.type === "tool_use" && x.name === tool.name);
    if (block && block.input && check(block.input)) return block.input;
    if (data.stop_reason === "max_tokens" || !search || block) break;
    messages.push({ role: "assistant", content: data.content });
    if (data.stop_reason !== "pause_turn") {
      messages.push({ role: "user", content: [{ type: "text", text: `Now call ${tool.name} with the full answer.` }] });
      force = true;
    }
  }
  throw new Error("bad_shape");
}
async function tryTwice(fn) {
  try { return await fn(MODEL); } catch (e) { console.error("retry", e.message); return await fn(FAST); }
}
function clip(s, n) { return String(s == null ? "" : s).slice(0, n); }
function cleanLines(lines, max) {
  return (Array.isArray(lines) ? lines : []).filter(l => l && (ROLES[l.role] || l.role === "host") && l.line).slice(0, max)
    .map(l => ({ role: l.role, stance: clip(l.stance, 20), line: clip(l.line, 600) }));
}
function cleanEvidence(list, max) {
  return (Array.isArray(list) ? list : []).filter(e => e && e.title).slice(0, max)
    .map(e => ({ side: e.side === "against" ? "against" : "for", title: clip(e.title, 80), detail: clip(e.detail, 320) }));
}
function cleanWords(list, max) {
  return (Array.isArray(list) ? list : []).filter(w => w && w.term).slice(0, max).map(w => ({ term: clip(w.term, 60), plain: clip(w.plain, 240) }));
}
function fileText(f) {
  f = f || {};
  const ev = Array.isArray(f.evidence) ? f.evidence.slice(0, 12) : [];
  return `${clip(f.title, 100)} (${clip(f.kind, 12)})\n${clip(f.claim, 700)}\nEVIDENCE:\n` + (ev.length ? ev.map(e => `- [${e.side === "against" ? "AGAINST" : "FOR"}] ${clip(e.title, 80)}: ${clip(e.detail, 320)}`).join("\n") : "(none)");
}
function historyText(h, max) {
  const a = Array.isArray(h) ? h.slice(-(max || 24)) : [];
  if (!a.length) return "(just getting started)";
  return a.map(x => `${clip(x && x.who, 40)}: ${clip(x && x.text, 600)}`).join("\n");
}
function limited(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  const now = Date.now(), hr = 3600e3;
  const list = (hits.get(ip) || []).filter(t => now - t < hr);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > HOURLY_LIMIT;
}

// ---------- handler ----------
module.exports = async (req, res) => {
  if (!(await require("./_lwgate")(req, res, "mystery-vault"))) return;
  if (!allowedRequest(req)) return blockRequest(res);
  if (req.method === "GET") return res.json({ ok: true, anthropic_key_set: !!process.env.ANTHROPIC_API_KEY, model: MODEL, fast_model: FAST, web_search: SEARCH_ON });
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: "missing_key" });
  if (limited(req)) return res.status(429).json({ error: "slow_down", message: "The vault needs a breather! Come back in a little while." });
  const body = req.body || {};
  try {
    if (body.part === "open") return res.json(await open(body));
    if (body.part === "turn") return res.json(await turn(body));
    if (body.part === "listen") return res.json(await listen(body));
    if (body.part === "reading") return res.json(await reading(body));
    if (body.part === "trick") return res.json(await trick(body));
    if (body.part === "closed") return res.json(await closed(body));
    if (body.part === "blend") return res.json(await blend(body));
    return res.status(400).json({ error: "unknown_part" });
  } catch (e) {
    console.error(e);
    return res.status(502).json({ error: "failed", message: "Something creaked in the vault. Please try again." });
  }
};

// ---------- website lock ----------
// Only answer this tool's own pages and Paul's websites, so nobody else can run the tool on his credits.
// Add more sites in Vercel with an ALLOWED_SITES setting (comma separated); set LOCK_OFF to 1 to switch the lock off.
function allowedRequest(req) {
  if (String(process.env.LOCK_OFF || "") === "1") return true;
  const sites = ["nusparkpublishing.com", "nusparkmarketing.com", "nusparklearnwow.com"]
    .concat(String(process.env.ALLOWED_SITES || "").split(",").map(s => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean));
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase().split(":")[0];
  const ok = u => {
    try {
      const h = new URL(u).hostname.toLowerCase();
      return h === host || h === "localhost" || h === "127.0.0.1" || sites.some(d => h === d || h.endsWith("." + d));
    } catch (e) { return false; }
  };
  const origin = req.headers.origin, ref = req.headers.referer || req.headers.referrer;
  if (origin && origin !== "null") return ok(origin);
  if (ref) return ok(ref);
  return req.method === "GET";
}
function blockRequest(res) {
  res.statusCode = 403;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error: "not_allowed", message: "This tool only works on NuSpark websites." }));
}
