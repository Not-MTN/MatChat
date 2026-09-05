/**
 * Curated, categorized emoji dataset used by the pickers in the chat UI.
 *
 * A hand-picked set (instead of the previous "every code point in a range")
 * keeps the list renderable and legible on every device — wide desktop fonts,
 * compact phones and low-end Android included — while still covering the emoji
 * people actually send. Emoji are grouped into friendly sections with keyword
 * lists each, so the search box can match by meaning ("love", "party", "food")
 * not just by pasted glyph. This module is dependency-free and shared by all
 * pickers (composer insert + reactions).
 */

export interface EmojiCategory {
  id: string;
  /** Short label used on the category tab. */
  name: string;
  keywords: string;
  emojis: string[];
}

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "smileys",
    name: "Smileys & emotion",
    keywords: "happy smile laugh grin joy funny wow cool face love kudos silly angry sad cry tears roll eyes",
    emojis: [
      "😀","😃","😄","😁","😆","😅","🤣","😂","🙂","🙃","😉","😊","😇","🥰","😍","🤩","😘","😗","😋","😛","😜","🤪","😝","🤑","🤗","🤭","🤫","🤔","😐","😑","😶","😏","😒","🙄","😬","🤥","😌","😔","😪","🤤","😴","😷","🤒","🤕","🤢","🤮","🤧","🥵","🥶","🥴","😵","🤯","🤠","🥳","🥸","😎","🤓","🧐","😕","😟","🙁","😮","😲","😳","🥺","😨","😰","😥","😢","😭","😱","😖","😣","😞","😓","😩","😫","🥱","😤","😡","😠","🤬","😈","👿","💀","💩","🤡","👻","👽","🤖","😺","😸","😹","😻","🙀","😿","😾"
    ],
  },
  {
    id: "gestures",
    name: "Gestures & people",
    keywords: "hand thumbs up like party clap wave hello bye ok yes no prayer thanks stop fist punch point people person man woman boy girl baby",
    emojis: [
      "👍","👎","👌","✌️","🤞","🤟","🤘","🤙","👈","👉","👆","👇","☝️","✋","🤚","🖐️","🖖","👋","🤌","🫶","🤝","🙏","✍️","💪","🦾","👂","👃","🧠","🦷","👅","👄","👀","🧑","👨","👩","🧓","👴","👵","👦","👧","🧒","👶","👼","🧑‍💻","👨‍💻","👩‍💻","👨‍🎓","👩‍🎓","👨‍🚀","👩‍🚀","👨‍🍳","👩‍🍳","👨‍🎤","👩‍🎤","👨‍⚕️","👩‍⚕️","👮","🕵️","💂","👷","🤴","👸","🤵","👰","🤰","🤱","🏃","🚶","💃","🕺","🧘","🤸","🤼","🤹","👯"
    ],
  },
  {
    id: "hearts",
    name: "Love & hearts",
    keywords: "love heart kiss crush romance valentine affection pink red purple broken hearts couple",
    emojis: [
      "❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💔","❤️‍🔥","❤️‍🩹","💕","💞","💓","💗","💖","💘","💝","💟","💌","💋","💑","👩‍❤️‍👨","👨‍❤️‍👨","👩‍❤️‍👩"
    ],
  },
  {
    id: "animals",
    name: "Animals & nature",
    keywords: "animal cat dog pet paw lion tiger bear panda fox rabbit bird owl snake frog turtle whale fish octopus bug butterfly flower plant tree leaf cactus sun moon star rain snow fire lightning",
    emojis: [
      "🐶","🐱","🐭","🐹","🐰","🦊","🐻","🐼","🐻‍❄️","🐨","🐯","🦁","🐮","🐷","🐸","🐵","🐔","🐧","🐦","🐤","🦆","🦅","🦉","🦇","🐺","🐴","🦄","🐝","🐛","🦋","🐌","🐞","🕷️","🐢","🐍","🦖","🦕","🐙","🦑","🦞","🦀","🐡","🐠","🐟","🐬","🐳","🐋","🦈","🐊","🐅","🐆","🦓","🦍","🐘","🦒","🐃","🐄","🐎","🐖","🐏","🐐","🦌","🦮","🐈","🐓","🦃","🦚","🦜","🕊️","🐇","🦝","🦔","🌵","🌲","🌳","🌴","🌱","🌿","☘️","🍀","🎍","🎋","🍃","🍂","🍁","🍄","🌾","💐","🌷","🌹","🥀","🌺","🌸","🌼","🌻","🌞","🌝","🌛","🌙","⭐","🌟","💫","✨","☀️","⛅","☁️","❄️","⛄","🌊","🌈","☔","⚡","🔥","💧","🌧️","🌨️","🌩️","🌪️","🌫️","🌬️"
    ],
  },
  {
    id: "food",
    name: "Food & drink",
    keywords: "food eat drink fruit pizza burger cake coffee tea wine beer meal snack sweet dessert breakfast lunch dinner cooking",
    emojis: [
      "🍏","🍎","🍐","🍊","🍋","🍌","🍉","🍇","🍓","🫐","🍈","🍒","🍑","🥭","🍍","🥥","🥝","🍅","🥑","🥦","🥬","🥒","🌶️","🫑","🌽","🥕","🧄","🧅","🥔","🍠","🥐","🥯","🍞","🥖","🥨","🧀","🥚","🍳","🧈","🥞","🧇","🥓","🥩","🍗","🍖","🌭","🍔","🍟","🍕","🥪","🥙","🌮","🌯","🥗","🥘","🥫","🍝","🍜","🍲","🍛","🍣","🍱","🥟","🍤","🍙","🍚","🍘","🍥","🍢","🍡","🍧","🍨","🍦","🥧","🧁","🍰","🎂","🍮","🍭","🍬","🍫","🍿","🍩","🍪","🥜","🍯","🥛","🍼","☕","🍵","🧃","🥤","🧋","🍶","🍺","🍻","🥂","🍷","🥃","🍸","🍹","🧉","🍾"
    ],
  },
  {
    id: "activity",
    name: "Activity & sports",
    keywords: "sport game play football soccer basketball tennis run gym workout activity hobby travel celebration party music movie art fun concert",
    emojis: [
      "⚽","🏀","🏈","⚾","🎾","🏐","🏉","🎱","🏓","🏸","🏒","🏑","🏏","⛳","🏹","🎣","🥊","🥋","🎽","🛹","🛼","🎿","⛷️","🏂","🤼","🤸","🤺","🏌️","🏇","🏄","🏊","🚣","🧗","🚵","🚴","🏆","🥇","🥈","🥉","🏅","🎖️","🏵️","🎗️","🎟️","🎪","🎭","🎨","🎬","🎤","🎧","🎼","🎹","🥁","🎷","🎺","🎸","🎻","🎲","♟️","🎯","🎳","🎮","🎰","🧩","🪁","🛶","⚽","🥅"
    ],
  },
  {
    id: "travel",
    name: "Places & travel",
    keywords: "travel trip flight plane car train bus boat ship mountain beach world map globe city building house home castle hotel clock watch time space",
    emojis: [
      "🚗","🚕","🚙","🚌","🚎","🏎️","🚓","🚑","🚒","🚐","🚚","🚛","🚜","🛴","🚲","🛵","🏍️","🛺","🚨","🚍","🚘","🚖","🚡","🚠","🚟","🚃","🚋","🚞","🚝","🚄","🚅","🚈","🚂","🚆","🚇","🚊","🚉","✈️","🛫","🛬","🛩️","💺","🛰️","🚀","🛸","🚁","⛵","🚤","🛥️","🛳️","⛴️","🚢","⚓","⛽","🚧","🚦","🚥","🚏","🗺️","🗿","🗽","🗼","🏰","🏯","🏟️","🎡","🎢","🎠","⛲","🏖️","🏝️","🏜️","🌋","⛰️","🏔️","🗻","🏕️","⛺","🛖","🏠","🏡","🏘️","🏗️","🏭","🏢","🏬","🏥","🏦","🏨","🏪","🏫","🏩","💒","⛪","🕌","🕍","🛕","🕋","⛩️"
    ],
  },
  {
    id: "objects",
    name: "Objects",
    keywords: "gift present box bell book pen phone camera music bulb lamp money bill tool science lightbulb star clock gadget tech computer",
    emojis: [
      "⌚","📱","📲","💻","⌨️","🖥️","🖨️","🖱️","🕹️","💾","💿","📷","📸","📹","🎥","📞","☎️","📺","📻","⏰","⏳","📡","🔋","🔌","💡","🔦","🕯️","💸","💵","💴","💶","💷","💰","💳","💎","🧰","🔧","🔨","⚙️","🧲","🔫","💣","🔪","🔮","🔬","🔭","💊","💉","🧪","🧬","🔬","🛁","🚿","🧼","🪥","🧸","🪆","🛍️","🛒","🎁","🎈","🎏","🎀","🪄","🎊","🎉","🎎","🏮","🧧","✉️","📩","📨","📧","💌","📥","📤","📦","🏷️","📃","📄","📊","📈","📉","📅","📆","🗑️","📋","📁","📂","📰","📓","📔","📒","📕","📗","📘","📙","📚","📖","🔖","🔗","📎","📏","📐","📌","📍","✂️","🖊️","🖋️","✒️","🖌️","🖍️","📝","✏️","🔍","🔎","🔒","🔓","🔐","📀","📼"
    ],
  },
  {
    id: "symbols",
    name: "Symbols",
    keywords: "check mark cross warning danger stop go number letter signs yes no star question exclamation clear symbols",
    emojis: [
      "♠️","♣️","♥️","♦️","🔔","🔕","📣","📢","📶","🈁","🈂️","🅰️","🅱️","🆎","🆑","🆒","🆓","🆔","🆕","🆖","🆗","🆘","🆙","🆚","🈚","🈶","🈸","🈷️","🈺","🈴","🈳","🈵","🈲","🉑","🉐","❗","❕","❓","❔","‼️","⁉️","⭕","✅","❌","❎","➡️","🔃","🔁","🔂","🔄","⏫","⏬","⏩","⏪","🔀","🔉","🔊","🔇","📴","📳","🔣","🔤","🔡","🔠","🔢","🔢","🔟","🆕","👀","💤","💢","💥","💦","💨","💫","♨️","💯","💬","💭","🗨️","🗯️","🛑","🚫","⛔","🔞","🚭","🚯","🚱","🚳","🚷","📵","🔴","🟠","🟡","🟢","🔵","🟣","🟤","⚫","⚪","🔸","🔹","🔺","🔻","💠","🔘","🔲","🔳"
    ],
  },
  {
    id: "flags",
    name: "Flags",
    keywords: "flag country nation world international global region usa america united states uk britain canada australia europe asia",
    emojis: [
      "🇺🇸","🇬🇧","🇨🇦","🇦🇺","🇳🇿","🇮🇪","🇫🇷","🇩🇪","🇮🇹","🇪🇸","🇵🇹","🇳🇱","🇧🇪","🇨🇭","🇦🇹","🇸🇪","🇳🇴","🇩🇰","🇫🇮","🇮🇸","🇵🇱","🇨🇿","🇬🇷","🇭🇺","🇷🇴","🇺🇦","🇷🇺","🇹🇷","🇮🇱","🇦🇪","🇸🇦","🇶🇦","🇪🇬","🇲🇦","🇿🇦","🇳🇬","🇰🇪","🇮🇳","🇵🇰","🇧🇩","🇱🇰","🇳🇵","🇨🇳","🇯🇵","🇰🇷","🇻🇳","🇹🇭","🇲🇾","🇮🇩","🇵🇭","🇧🇷","🇲🇽","🇦🇷","🇨🇱","🇨🇴","🇺🇳","🏳️","🏳️‍🌈","🏳️‍⚧️","🇪🇺"
    ],
  },
];

/** A single emoji flattened with the category that owns it (for browsing/search). */
export interface EmojiEntry {
  char: string;
  categoryId: string;
  categoryName: string;
}

/** Deduplicated, ordered view of every emoji across all categories. */
export const ALL_EMOJIS: EmojiEntry[] = (() => {
  const out: EmojiEntry[] = [];
  const seen = new Set<string>();
  for (const cat of EMOJI_CATEGORIES) {
    for (const char of cat.emojis) {
      if (seen.has(char)) continue;
      seen.add(char);
      out.push({ char, categoryId: cat.id, categoryName: cat.name });
    }
  }
  return out;
})();

/**
 * Small hand-tuned dictionary so typing a word lands on the emoji people mean,
 * even when that meaning isn't obvious from the glyph itself.
 */
const ALIASES: Record<string, string[]> = {
  ok: ["👌"], thumbsup: ["👍"], up: ["👍"], like: ["👍", "❤️"],
  dislike: ["👎"], no: ["👎", "🚫"], love: ["❤️", "🥰", "😍", "💖"],
  heart: ["❤️"], laugh: ["😂", "🤣", "😄"], lol: ["😂", "🤣"],
  haha: ["😂", "🤣"], funny: ["😂", "🤣", "😜"], cry: ["😢", "😭"],
  sad: ["😢", "😭", "😞"], pray: ["🙏"], thanks: ["🙏"], thank: ["🙏"],
  sorry: ["🙏", "😔", "🥺"], good: ["👍", "🙌"], great: ["👏", "🙌"],
  nice: ["👍", "😊"], cool: ["😎", "🆒", "🥶"], wow: ["😮", "😲", "🤯"],
  angry: ["😡", "😠", "🤬"], mad: ["😡"], party: ["🥳", "🎉", "🎊"],
  celebrate: ["🎉", "🥳", "🍾"], clap: ["👏"], congrats: ["🎉", "👏"],
  hooray: ["🎉", "🥳"], win: ["🏆", "🎉"], wow_face: ["😲"],
  sleepy: ["😴", "🥱"], tired: ["😴", "🥱"], smile: ["😊", "🙂"],
  wink: ["😉"], kiss: ["😘", "💋"], peace: ["✌️", "🕊️"], panda: ["🐼"],
  cat: ["🐱", "😸"], dog: ["🐶"], fire: ["🔥"], hot: ["🔥", "🥵"],
  food: ["🍔", "🍕", "🍝"], hungry: ["😋", "🍽️"], pizza: ["🍕"],
  coffee: ["☕"], tea: ["🍵", "☕"], beer: ["🍺", "🍻"], birthday: ["🎂", "🎁"],
  gift: ["🎁", "🎀"], present: ["🎁"], xmas: ["🎄", "🎁"], christmas: ["🎄", "🎁"],
  cake: ["🎂", "🍰"], money: ["💰", "💸", "🤑"], cash: ["💵", "💰"],
  rich: ["💰", "🤑"], broke: ["💸", "🪙"], star: ["⭐", "🌟"], moon: ["🌙"],
  sun: ["☀️"], rain: ["🌧️", "☔"], snow: ["❄️", "⛄", "⛷️"], storm: ["⛈️", "🌩️"],
  lightning: ["⚡"], skull: ["💀"], dead: ["💀"], poop: ["💩"],
  shhh: ["🤫"], silent: ["🤫", "🤐"], secret: ["🤫"], zzz: ["💤"],
  bye: ["👋", "🙋"], hi: ["👋", "🙋"], hello: ["👋", "🙋", "😀"],
  yes: ["✅", "👍", "✔️"], nooo: ["🙅", "❌"], wrong: ["❌", "⚠️"],
  check: ["✅", "☑️"], warning: ["⚠️"], danger: ["⚠️", "☠️"], stop: ["🛑", "✋"],
  go: ["🏃", "🚀"], run: ["🏃", "💨"], rock: ["🤘"], metal: ["🤘"],
  muscle: ["💪", "🦾"], strong: ["💪"], gym: ["💪", "🏋️"], sport: ["🏆", "⚽"],
  football: ["⚽"], soccer: ["⚽"], basketball: ["🏀"], tennis: ["🎾"],
  swimming: ["🏊"], travel: ["✈️", "🗺️"], flight: ["✈️", "🛫"], plane: ["✈️"],
  train: ["🚄", "🚆"], car: ["🚗"], space: ["🚀", "👨‍🚀"], rocket: ["🚀"],
  mountain: ["⛰️", "🏔️"], beach: ["🏖️", "🏝️"], sunbath: ["🏖️"],
  music: ["🎵", "🎶", "🎧", "🎸"], song: ["🎵", "🎶"], movie: ["🎬", "🎥"],
  film: ["🎬", "🎥"], game: ["🎮", "🎲"], games: ["🎮"], play: ["🎮", "🎯", "▶️"],
  video: ["🎥", "🎬", "📹"], phone: ["📱", "📞", "📲"], call: ["📞", "📱", "📲"],
  computer: ["💻", "🖥️"], laptop: ["💻"], message: ["💬", "✉️", "📩"],
  mail: ["✉️", "📧"], book: ["📖", "📚"], read: ["📖", "📚"], write: ["✍️", "📝"],
  study: ["📚", "✍️", "🎓"], learn: ["📚", "🧠"], school: ["🎒", "🏫", "✏️"],
  sleep: ["😴", "🛌", "💤"], dream: ["💭", "🌙"], think: ["🤔", "💭"],
  hmm: ["🤔"], confused: ["😕", "🤔"], scared: ["😨", "😱"], shocked: ["😱", "😲", "🫨"],
  scream: ["😱", "🙀"], surprise: ["😲", "😮", "🎉"], eyes: ["👀", "👁️"],
  genius: ["🤓", "🧠", "💡"], brain: ["🧠"], smart: ["🧠", "🤓", "🎓"],
  idea: ["💡"], lightbulb: ["💡"], bulb: ["💡"], sunflowers: ["🌻"],
  flower: ["🌸", "🌺", "🌹", "💐"], rose: ["🌹"], forest: ["🌲", "🌳"],
  plant: ["🌱", "🪴"], tree: ["🌳", "🌲"], garden: ["🌱", "🌷"],
  weather: ["🌤️", "🌦️", "🌈"], rainbow: ["🌈"], butterfly: ["🦋"],
  bee: ["🐝"], honey: ["🍯", "🐝"], fish: ["🐟", "🐠"], seafood: ["🦞", "🦀", "🦐"],
  spider: ["🕷️"], duck: ["🦆"], bird: ["🐦", "🕊️", "🦅"], eagle: ["🦅"],
  owl: ["🦉"], wolf: ["🐺"], fox: ["🦊"], bear: ["🐻"], tiger: ["🐯"],
  lion: ["🦁"], monkey: ["🐵", "🐒"], elephant: ["🐘"], unicorn: ["🦄"],
  horse: ["🐴", "🏇"], cow: ["🐮", "🐄"], pig: ["🐷", "🐖"], chicken: ["🐔", "🍗"],
  wine: ["🍷", "🍾"], drink: ["🥤", "🍹", "🍺"], water: ["💧", "🚰"],
  juice: ["🧃", "🍹"], fresh: ["🌿", "🍃", "😎"], new: ["🆕", "🌟", "✨"],
  sparkle: ["✨", "🌟", "💫"], lucky: ["🍀", "🪄"], magic: ["✨", "🪄", "🔮"],
  wizard: ["🧙", "🪄"], ghost: ["👻"], alien: ["👽", "🛸"], ufo: ["🛸", "👽"],
  robot: ["🤖"], baby: ["👶", "🍼"], child: ["👶", "👧", "🧒"], family: ["👨‍👩‍👧", "👨‍👩‍👦", "👪"],
  friends: ["👯", "👫", "🧑‍🤝‍🧑"], buddy: ["👫", "🤝"], best: ["💯", "🤝"],
  hundred: ["💯"], percent: ["💯"], aok: ["👌"], perfect: ["👌", "💯", "✨"],
  ball: ["⚽", "🎾", "🏀"], clock: ["🕐", "⏰", "🕒"], time: ["⏰", "🕒", "⌛"],
  hour: ["🕐", "⏰"], moneybags: ["💰"], bank: ["🏦"], shopping: ["🛍️", "🛒"],
  shop: ["🛍️", "🛒"], buy: ["🛍️", "🛒", "💳"], credit: ["💳", "💵"],
  art: ["🎨"], paint: ["🎨", "🖌️"], camera: ["📷", "📸"], pic: ["📷", "🖼️", "📸"],
  photo: ["📷", "📸", "🖼️"], selfie: ["🤳", "📸"], dance: ["💃", "🕺", "🎶"],
  sing: ["🎤", "🎶"], singer: ["🎤", "🎶", "🎙️"], mic: ["🎤", "🎙️", "🎧"],
  headphones: ["🎧"], speaker: ["🔊", "🔉"], bell: ["🔔", "🛎️"], ring: ["🔔", "💍"],
  wifi: ["📶", "🌐"], net: ["🌐", "📶"], web: ["🌐"], world: ["🌍", "🌎", "🌏"],
  globe: ["🌍", "🌎", "🌏"], map: ["🗺️", "📍"], pin: ["📍", "📌"], location: ["📍", "🗺️"],
  trophy: ["🏆"], medal: ["🥇", "🥈", "🥉", "🏅"], crown: ["👑", "🤴", "👸"],
  king: ["🤴", "👑"], queen: ["👸", "👑"], princess: ["👸", "👑", "🤴"],
  superhero: ["🦸", "🦸‍♀️", "🦸‍♂️"], hero: ["🦸", "💪"], nurse: ["👩‍⚕️", "👨‍⚕️", "🩺"],
  doctor: ["👨‍⚕️", "👩‍⚕️", "🩺"], health: ["❤️", "💪", "🍏"], sick: ["🤒", "🤢", "🤕"],
  flu: ["🤧", "🤒"], dizzy: ["😵", "😵‍💫", "🥴"], pills: ["💊", "💉"],
  germ: ["🦠", "🧫"], bacteria: ["🦠"], bath: ["🛁", "🛀"], shower: ["🚿", "🧼"],
  clean: ["✨", "🧼", "🧹"], brush: ["🪥"], wash: ["🧼", "🚿"],
  home: ["🏠", "🏡", "🏘️"], house: ["🏠", "🏡"], building: ["🏢", "🏬", "🏙️"],
  city: ["🏙️", "🌆", "🏢"], church: ["⛪", "🙏"], mosque: ["🕌", "🙏"],
  god: ["🙏", "⛪", "🛐"], pray_hands: ["🙏"], happy_birthday: ["🎂", "🎈", "🎉"],
  balloon: ["🎈"], fireworks: ["🎆", "🎇"], boom: ["💥", "💣"], bomb: ["💣"],
  energy: ["⚡", "🔋"], battery: ["🔋"], charge: ["🔋", "⚡"], low_battery: ["🪫"],
  moon_face: ["🌚", "🌝"], clown: ["🤡"], troll: ["🤡"], police: ["👮", "🚔", "🚓"],
  cop: ["👮", "🚓"], thief: ["🥷", "🦹", "💰"], ninja: ["🥷"], pirate: ["🏴‍☠️", "☠️"],
  flag: ["🏳️", "🚩"], holiday: ["🌴", "🏖️", "✈️"], vacation: ["🌴", "🏖️", "🛫"],
  partying: ["🥳", "🎉"], cheers: ["🥂", "🍻"], toast: ["🥂", "🍞"], bread: ["🍞", "🥖"],
  sandwich: ["🥪", "🍔"], burger: ["🍔"], fries: ["🍟"], ramen: ["🍜"],
  noodles: ["🍜", "🍝"], sushi: ["🍣"], egg: ["🥚", "🍳"], salad: ["🥗", "🥬"],
  veggie: ["🥦", "🥕", "🥬"], fruit: ["🍎", "🍇", "🍓"], apple: ["🍎"],
  banana: ["🍌"], grape: ["🍇"], berry: ["🫐", "🍓"], watermelon: ["🍉"],
  cherry: ["🍒"], avocado: ["🥑"], sweets: ["🍬", "🍭", "🍫"], candy: ["🍬", "🍭"],
  chocolate: ["🍫", "🍩"], donut: ["🍩"], icecream: ["🍦", "🍧", "🍨"],
  popcorn: ["🍿"], nuts: ["🥜", "🤪"], peanut: ["🥜", "🥜🍯"],
};

/** Normalize search text so we can match category keywords and aliases. */
function normalize(t: string): string {
  return t.toLowerCase().replace(/\s+/g, " ").trim();
}

function pushUnique(chars: string[], seen: Set<string>, c: string) {
  if (!seen.has(c)) {
    seen.add(c);
    chars.push(c);
  }
}

/**
 * Best-effort emoji search that understands meaning:
 *   • pasting an actual emoji returns it (and substring matches),
 *   • common words ("love", "party", "food", "ok") resolve via the alias map,
 *   • category names/keywords surface the whole relevant group.
 * Order is roughly relevance-first. Empty results mean "no match".
 */
export function searchEmojis(query: string): string[] {
  const q = normalize(query);
  if (!q) return [];
  const words = q.split(/[^a-z0-9]+/).filter(Boolean);

  const results: string[] = [];
  const seen = new Set<string>();

  // 1) word-for-word aliases (strongest signal — e.g. "love" → hearts first)
  const aliased = new Set<string>();
  for (const w of words) {
    const hits = ALIASES[w];
    if (!hits) continue;
    aliased.add(w);
    for (const c of hits) pushUnique(results, seen, c);
  }

  // 2) emoji pasted / glyph substring (a pasted glyph usually matches exactly,
  //    and a plain word will simply never appear inside an emoji string)
  for (const e of ALL_EMOJIS) if (e.char.includes(q)) pushUnique(results, seen, e.char);

  // 3) words that don't already have a precise alias can fall back to surfacing
  //    the whole matching category ("food", "animals", "sport", ...)
  for (const w of words) {
    if (aliased.has(w)) continue;
    for (const cat of EMOJI_CATEGORIES) {
      if (normalize(cat.name).includes(w)) {
        for (const c of cat.emojis) pushUnique(results, seen, c);
      } else if (normalize(cat.keywords).includes(w)) {
        for (const c of cat.emojis) pushUnique(results, seen, c);
      }
    }
  }

  return results;
}
