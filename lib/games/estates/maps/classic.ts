import type { EstatesMap } from "../types";

/**
 * The Classic map — MatChat Estates' founding city.
 *
 * Forty spaces in the familiar SHAPE a property-trading board has (eight
 * color groups rising in value, four rails, two utilities, four constants in
 * the corners, two wells of fate between them) — and not one name, card text
 * or color taken from any published game. Property-trading mechanics are a
 * genre; names and texts are expression, and the expression here is ours.
 *
 * The value curve rises side by side as the loop returns to the departure
 * space: cheap streets where the bus drops you off, the gilded quarter where
 * the loop ends. House costs double from the early groups to the late ones,
 * which is the whole early-game bargain: cheap streets develop fast and
 * sting early; the gilded quarter develops slow and ends arguments.
 */
export const classic: EstatesMap = {
  id: "classic",
  name: "Founder's Row",
  tagline: "The founding city, block by block.",
  version: 1,
  economy: {
    salary: 200,
    startingMoney: 1500,
    utilityMultipliers: [4, 10],
  },
  /* The painted wards — one postcard per color group (the deed's picture)
     and the little glyph a tile face carries, so the city reads from
     across the table: smoke and brick where the bus drops you, the gilded
     quarter where the loop ends. */
  art: {
    ember: "/games/estates-group-ember.jpg",
    frost: "/games/estates-group-frost.jpg",
    rose: "/games/estates-group-rose.jpg",
    amber: "/games/estates-group-amber.jpg",
    crimson: "/games/estates-group-crimson.jpg",
    gold: "/games/estates-group-gold.jpg",
    jade: "/games/estates-group-jade.jpg",
    indigo: "/games/estates-group-indigo.jpg",
  },
  glyphs: {
    ember: "🏭",
    frost: "❄️",
    rose: "🌸",
    amber: "🌾",
    crimson: "🔥",
    gold: "👑",
    jade: "🍃",
    indigo: "💎",
  },
  spaces: [
    /* The departure corner, and the cheap side of town. */
    { kind: "go", name: "Departure" },
    { kind: "property", name: "Soot Alley", group: "ember", color: "#8a5a3b", price: 60, rent: [2, 10, 30, 90, 160, 250], houseCost: 50 },
    { kind: "draw", deck: "folk" },
    { kind: "property", name: "Coalwalk", group: "ember", color: "#8a5a3b", price: 60, rent: [4, 20, 60, 180, 320, 450], houseCost: 50 },
    { kind: "tax", name: "City Tax", amount: 200 },
    { kind: "rail", name: "Tram Loop", price: 200, rent: [25, 50, 100, 200] },
    { kind: "property", name: "Icehouse Lane", group: "frost", color: "#7fb4d8", price: 100, rent: [6, 30, 90, 270, 400, 550], houseCost: 50 },
    { kind: "draw", deck: "fortune" },
    { kind: "property", name: "Frostmere Road", group: "frost", color: "#7fb4d8", price: 100, rent: [6, 30, 90, 270, 400, 550], houseCost: 50 },
    { kind: "property", name: "Glacier Steps", group: "frost", color: "#7fb4d8", price: 120, rent: [8, 40, 100, 300, 450, 600], houseCost: 50 },
    { kind: "jail", name: "The Lockup" },

    /* The second side: the garden wards. */
    { kind: "property", name: "Petal Court", group: "rose", color: "#c76b98", price: 140, rent: [10, 50, 150, 450, 625, 750], houseCost: 100 },
    { kind: "utility", name: "Power Grid", price: 150 },
    { kind: "property", name: "Blossom Row", group: "rose", color: "#c76b98", price: 140, rent: [10, 50, 150, 450, 625, 750], houseCost: 100 },
    { kind: "property", name: "Flourish Avenue", group: "rose", color: "#c76b98", price: 160, rent: [12, 60, 180, 500, 700, 900], houseCost: 100 },
    { kind: "rail", name: "Harbor Ferry", price: 200, rent: [25, 50, 100, 200] },
    { kind: "property", name: "Harvest Way", group: "amber", color: "#d98e32", price: 180, rent: [14, 70, 200, 550, 750, 950], houseCost: 100 },
    { kind: "draw", deck: "folk" },
    { kind: "property", name: "Granary Lane", group: "amber", color: "#d98e32", price: 180, rent: [14, 70, 200, 550, 750, 950], houseCost: 100 },
    { kind: "property", name: "Wheatfield Boulevard", group: "amber", color: "#d98e32", price: 200, rent: [16, 80, 220, 600, 800, 1000], houseCost: 100 },
    { kind: "free", name: "Fountain Rest" },

    /* The third side: the forge quarter and the gilded row. */
    { kind: "property", name: "Emberline Street", group: "crimson", color: "#c0392b", price: 220, rent: [18, 90, 250, 700, 875, 1050], houseCost: 150 },
    { kind: "draw", deck: "fortune" },
    { kind: "property", name: "Forge Quay", group: "crimson", color: "#c0392b", price: 220, rent: [18, 90, 250, 700, 875, 1050], houseCost: 150 },
    { kind: "property", name: "Kiln Terrace", group: "crimson", color: "#c0392b", price: 240, rent: [20, 100, 300, 750, 925, 1100], houseCost: 150 },
    { kind: "rail", name: "Cliff Railway", price: 200, rent: [25, 50, 100, 200] },
    { kind: "property", name: "Gilder Street", group: "gold", color: "#d4ac0d", price: 260, rent: [22, 110, 330, 800, 975, 1150], houseCost: 150 },
    { kind: "property", name: "Aurum Row", group: "gold", color: "#d4ac0d", price: 260, rent: [22, 110, 330, 800, 975, 1150], houseCost: 150 },
    { kind: "utility", name: "Waterworks", price: 150 },
    { kind: "property", name: "Sovereign Way", group: "gold", color: "#d4ac0d", price: 280, rent: [24, 120, 360, 850, 1025, 1200], houseCost: 150 },
    { kind: "goto-jail", name: "The Officer" },

    /* The last side: the garden of kings and the crown itself. */
    { kind: "property", name: "Jade Market", group: "jade", color: "#1e9e78", price: 300, rent: [26, 130, 390, 900, 1100, 1275], houseCost: 200 },
    { kind: "property", name: "Celadon Park", group: "jade", color: "#1e9e78", price: 300, rent: [26, 130, 390, 900, 1100, 1275], houseCost: 200 },
    { kind: "draw", deck: "folk" },
    { kind: "property", name: "Viridian Place", group: "jade", color: "#1e9e78", price: 320, rent: [28, 150, 450, 1000, 1200, 1400], houseCost: 200 },
    { kind: "rail", name: "Metro Line", price: 200, rent: [25, 50, 100, 200] },
    { kind: "draw", deck: "fortune" },
    { kind: "property", name: "Sapphire Quay", group: "indigo", color: "#30499b", price: 350, rent: [35, 175, 500, 1100, 1300, 1500], houseCost: 200 },
    { kind: "tax", name: "Harbor Toll", amount: 100 },
    { kind: "property", name: "Crown Crescent", group: "indigo", color: "#30499b", price: 400, rent: [50, 200, 600, 1400, 1700, 2000], houseCost: 200 },
  ],
  decks: [
    {
      id: "fortune",
      name: "Fortune",
      cards: [
        { id: "f-tailwind", text: "A tailwind at your back. Fly straight to Departure and collect your salary.", effects: [{ type: "move-to", space: "go", collectGo: false }] },
        { id: "f-summons", text: "A summons arrives, sealed and unsympathetic. Report directly to the Lockup.", effects: [{ type: "go-to-jail" }] },
        { id: "f-ferry", text: "The ferry captain owes you a favor and insists on repaying it tonight. Board at once — sightseeing included.", effects: [{ type: "move-to", space: "Harbor Ferry", collectGo: true }] },
        { id: "f-festival", text: "A street festival blocks everything ahead. Take the long way back, three spaces worth.", effects: [{ type: "move-back", spaces: 3 }] },
        { id: "f-tram", text: "You catch a rattling tram and hold on until the first station that will take you. If someone owns it, pay them double for the trouble.", effects: [{ type: "move-nearest", spaceKind: "rail", rentMultiplier: 2 }] },
        { id: "f-grid", text: "A spark jumps the power grid downtown. Rush to the nearest utility; if it has an owner, they charge you triple for the scare.", effects: [{ type: "move-nearest", spaceKind: "utility", rentMultiplier: 3 }] },
        { id: "f-gala", text: "An invitation on heavy paper: you are expected at the Crown Gala, fashionably immediately.", effects: [{ type: "move-to", space: "Crown Crescent", collectGo: true }] },
        { id: "f-storm", text: "Storm damage across the city. Pay for repairs on every building you hold — 25 per house, 100 per hotel.", effects: [{ type: "repair", perHouse: 25, perHotel: 100 }] },
        { id: "f-annuity", text: "A dusty annuity surfaces in your favor. Collect 150 from the bank.", effects: [{ type: "money", amount: 150 }] },
        { id: "f-clemency", text: "The Mayor owes you one favor, signed and stamped. Keep this — it opens the Lockup door, once.", effects: [{ type: "jail-free" }] },
      ],
    },
    {
      id: "folk",
      name: "Townsfolk",
      cards: [
        { id: "k-hat", text: "The neighbors pass a hat for you, and it comes back heavy. Collect 50.", effects: [{ type: "money", amount: 50 }] },
        { id: "k-clinic", text: "The clinic sends its regards, and its bill. Pay 50.", effects: [{ type: "money", amount: -50 }] },
        { id: "k-bakery", text: "Your bakery takes first prize at the harvest fair. Collect 30.", effects: [{ type: "money", amount: 30 }] },
        { id: "k-refund", text: "You overpaid the city last year, and for once the city agrees. Refund of 45 issued.", effects: [{ type: "money", amount: 45 }] },
        { id: "k-garden", text: "The grand opening of your garden draws the whole ward. Collect 100.", effects: [{ type: "money", amount: 100 }] },
        { id: "k-roadworks", text: "Roadworks tear up your street. Pay 20 per house and 60 per hotel you hold.", effects: [{ type: "repair", perHouse: 20, perHotel: 60 }] },
        { id: "k-birthday", text: "You forgot three birthdays and feel terrible about it. Pay every other player 15 in apologies.", effects: [{ type: "money-each-player", amount: -15 }] },
        { id: "k-honor", text: "The town honors your years of service. Every other player chips in 20 for your portrait.", effects: [{ type: "money-each-player", amount: 20 }] },
        { id: "k-cellar", text: "The old cellar floods again, wine and all. Pay 75 for the cleanup.", effects: [{ type: "money", amount: -75 }] },
        { id: "k-cousin", text: "A distant cousin remembers you fondly in their will. Collect 25.", effects: [{ type: "money", amount: 25 }] },
      ],
    },
  ],
};
