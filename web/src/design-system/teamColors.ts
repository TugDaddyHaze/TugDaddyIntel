import type { LeagueId } from "@contracts/types";

export interface TeamColorPalette {
  abbr: string;
  league: LeagueId;
  name: string;
  /** Rich studio primary hex used for left leg spines, monogram fills & constellation node rings. */
  primary: string;
  /** Studio secondary accent hex used for 2px ticket notch pinstripes & duotone stack filaments. */
  secondary: string;
  /** Muted editorial luxury stub header fill tuned so typography stays razor-sharp (never harsh neon). */
  stubBg: string;
  /** WCAG AA (>=4.5:1) guaranteed text ink over stubBg. */
  textOnStub: "#F7F5EF" | "#0B0C10";
  /** RGB triplet for subtle 8-12% scroll-reactive ambient team aura behind the blueprint canvas. */
  glowRgb: string;
}

const DARK_INK = "#0B0C10" as const;
const LIGHT_INK = "#F7F5EF" as const;

function hexToRgbTriplet(hex: string): string {
  const clean = hex.replace("#", "");
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return "234, 179, 8";
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `${r}, ${g}, ${b}`;
}

function makeTeam(
  league: LeagueId,
  abbr: string,
  name: string,
  primary: string,
  secondary: string,
  stubBg: string,
  textOnStub: "#F7F5EF" | "#0B0C10" = LIGHT_INK
): TeamColorPalette {
  return {
    abbr,
    league,
    name,
    primary,
    secondary,
    stubBg,
    textOnStub,
    glowRgb: hexToRgbTriplet(primary),
  };
}

/**
 * Editorial 124-Team Studio Palette Registry
 * 32 NFL + 30 NBA + 30 MLB + 32 NHL — tuned for Direction B printed-ticket luxury & WCAG AA contrast.
 */
export const NFL_TEAMS: readonly TeamColorPalette[] = [
  makeTeam("nfl", "ARI", "Arizona Cardinals", "#9E2A3B", "#D9A441", "#6D1B28", LIGHT_INK),
  makeTeam("nfl", "ATL", "Atlanta Falcons", "#B22234", "#9AA3B0", "#761622", LIGHT_INK),
  makeTeam("nfl", "BAL", "Baltimore Ravens", "#3E2F7D", "#C89B3C", "#2B2158", LIGHT_INK),
  makeTeam("nfl", "BUF", "Buffalo Bills", "#1D56A8", "#C8323A", "#133C7A", LIGHT_INK),
  makeTeam("nfl", "CAR", "Carolina Panthers", "#1D7FB8", "#A5B0BD", "#125780", LIGHT_INK),
  makeTeam("nfl", "CHI", "Chicago Bears", "#1D365C", "#D45B2A", "#142642", LIGHT_INK),
  makeTeam("nfl", "CIN", "Cincinnati Bengals", "#D95B26", "#E6E1D8", "#B54416", LIGHT_INK),
  makeTeam("nfl", "CLE", "Cleveland Browns", "#C85324", "#5C3A28", "#4A2A1B", LIGHT_INK),
  makeTeam("nfl", "DAL", "Dallas Cowboys", "#214472", "#9DA9B8", "#152D4E", LIGHT_INK),
  makeTeam("nfl", "DEN", "Denver Broncos", "#D45824", "#1D3B68", "#162C50", LIGHT_INK),
  makeTeam("nfl", "DET", "Detroit Lions", "#1F74B5", "#AEB8C4", "#145385", LIGHT_INK),
  makeTeam("nfl", "GB", "Green Bay Packers", "#25583B", "#D9A938", "#1B432C", LIGHT_INK),
  makeTeam("nfl", "HOU", "Houston Texans", "#1C355B", "#C22E3E", "#122440", LIGHT_INK),
  makeTeam("nfl", "IND", "Indianapolis Colts", "#1F509A", "#CBD4E0", "#163B75", LIGHT_INK),
  makeTeam("nfl", "JAX", "Jacksonville Jaguars", "#137A86", "#C89D46", "#0D5962", LIGHT_INK),
  makeTeam("nfl", "KC", "Kansas City Chiefs", "#C42636", "#E2A93B", "#8F1A26", LIGHT_INK),
  makeTeam("nfl", "LAC", "Los Angeles Chargers", "#1D80C4", "#E6B422", "#135D92", LIGHT_INK),
  makeTeam("nfl", "LAR", "Los Angeles Rams", "#1D4FA8", "#E5B72B", "#143A7D", LIGHT_INK),
  makeTeam("nfl", "LV", "Las Vegas Raiders", "#8D96A3", "#D2D7DE", "#24272E", LIGHT_INK),
  makeTeam("nfl", "MIA", "Miami Dolphins", "#148B92", "#DE6B32", "#0D6369", LIGHT_INK),
  makeTeam("nfl", "MIN", "Minnesota Vikings", "#5B3B8C", "#E0B23D", "#412969", LIGHT_INK),
  makeTeam("nfl", "NE", "New England Patriots", "#1E365C", "#BE2E3C", "#142644", LIGHT_INK),
  makeTeam("nfl", "NO", "New Orleans Saints", "#C6A45B", "#E6DFD0", "#2A251B", LIGHT_INK),
  makeTeam("nfl", "NYG", "New York Giants", "#1D478A", "#BD2E3E", "#133266", LIGHT_INK),
  makeTeam("nfl", "NYJ", "New York Jets", "#1A6B4A", "#C8D5CE", "#134D35", LIGHT_INK),
  makeTeam("nfl", "PHI", "Philadelphia Eagles", "#165C63", "#A4B2B8", "#0F444A", LIGHT_INK),
  makeTeam("nfl", "PIT", "Pittsburgh Steelers", "#DDA520", "#C5CCD6", "#232119", LIGHT_INK),
  makeTeam("nfl", "SEA", "Seattle Seahawks", "#1C3F68", "#6EB83A", "#132D4C", LIGHT_INK),
  makeTeam("nfl", "SF", "San Francisco 49ers", "#A92732", "#C4A05C", "#7C1B23", LIGHT_INK),
  makeTeam("nfl", "TB", "Tampa Bay Buccaneers", "#B42B34", "#9E8D7B", "#7F1D24", LIGHT_INK),
  makeTeam("nfl", "TEN", "Tennessee Titans", "#2D6DA8", "#C83440", "#19385A", LIGHT_INK),
  makeTeam("nfl", "WAS", "Washington Commanders", "#7E2431", "#DFA630", "#5C1923", LIGHT_INK),
];

export const NBA_TEAMS: readonly TeamColorPalette[] = [
  makeTeam("nba", "ATL", "Atlanta Hawks", "#C22A3A", "#C8D138", "#8B1C28", LIGHT_INK),
  makeTeam("nba", "BKN", "Brooklyn Nets", "#8C95A2", "#E4E7EC", "#23262C", LIGHT_INK),
  makeTeam("nba", "BOS", "Boston Celtics", "#177E4C", "#C9A14A", "#105C37", LIGHT_INK),
  makeTeam("nba", "CHA", "Charlotte Hornets", "#147E96", "#6A5699", "#0E5B6E", LIGHT_INK),
  makeTeam("nba", "CHI", "Chicago Bulls", "#BE2638", "#D4D7DC", "#8B1A28", LIGHT_INK),
  makeTeam("nba", "CLE", "Cleveland Cavaliers", "#86253A", "#D2A24B", "#621A2A", LIGHT_INK),
  makeTeam("nba", "DAL", "Dallas Mavericks", "#1C5DA8", "#A8B7C9", "#134179", LIGHT_INK),
  makeTeam("nba", "DEN", "Denver Nuggets", "#224070", "#DFA52E", "#162C50", LIGHT_INK),
  makeTeam("nba", "DET", "Detroit Pistons", "#1F509E", "#C63140", "#163A75", LIGHT_INK),
  makeTeam("nba", "GSW", "Golden State Warriors", "#1E56A8", "#E3B229", "#153E7C", LIGHT_INK),
  makeTeam("nba", "HOU", "Houston Rockets", "#BD273D", "#A8B1BC", "#881B2B", LIGHT_INK),
  makeTeam("nba", "IND", "Indiana Pacers", "#1E3A68", "#E3AE2A", "#152B4F", LIGHT_INK),
  makeTeam("nba", "LAC", "LA Clippers", "#224C8A", "#C63442", "#173665", LIGHT_INK),
  makeTeam("nba", "LAL", "Los Angeles Lakers", "#643A8F", "#E3B330", "#49296B", LIGHT_INK),
  makeTeam("nba", "MEM", "Memphis Grizzlies", "#4B76A8", "#223D64", "#1A3253", LIGHT_INK),
  makeTeam("nba", "MIA", "Miami Heat", "#A62238", "#DE9D32", "#751727", LIGHT_INK),
  makeTeam("nba", "MIL", "Milwaukee Bucks", "#1B5B3A", "#D6C5A2", "#13432A", LIGHT_INK),
  makeTeam("nba", "MIN", "Minnesota Timberwolves", "#205082", "#6EB848", "#15385C", LIGHT_INK),
  makeTeam("nba", "NOP", "New Orleans Pelicans", "#1F3962", "#C43342", "#152847", LIGHT_INK),
  makeTeam("nba", "NYK", "New York Knicks", "#225AA8", "#DF6B28", "#163F7A", LIGHT_INK),
  makeTeam("nba", "OKC", "Oklahoma City Thunder", "#1C74B8", "#DE5D32", "#135488", LIGHT_INK),
  makeTeam("nba", "ORL", "Orlando Magic", "#1B66B2", "#B5C2D1", "#124A82", LIGHT_INK),
  makeTeam("nba", "PHI", "Philadelphia 76ers", "#1E58AC", "#C82F42", "#143E7D", LIGHT_INK),
  makeTeam("nba", "PHX", "Phoenix Suns", "#4E3A7E", "#DE6B26", "#39295F", LIGHT_INK),
  makeTeam("nba", "POR", "Portland Trail Blazers", "#C22E38", "#C8CFD8", "#8B1E26", LIGHT_INK),
  makeTeam("nba", "SAC", "Sacramento Kings", "#5B3B8C", "#B0B9C4", "#422968", LIGHT_INK),
  makeTeam("nba", "SAS", "San Antonio Spurs", "#8B95A2", "#D9DFE6", "#23262D", LIGHT_INK),
  makeTeam("nba", "TOR", "Toronto Raptors", "#BA243B", "#B8BEC8", "#86192A", LIGHT_INK),
  makeTeam("nba", "UTA", "Utah Jazz", "#2A446E", "#DFB233", "#1D3152", LIGHT_INK),
  makeTeam("nba", "WAS", "Washington Wizards", "#1D3E73", "#C52E42", "#142D54", LIGHT_INK),
];

export const MLB_TEAMS: readonly TeamColorPalette[] = [
  makeTeam("mlb", "ARI", "Arizona Diamondbacks", "#A2273B", "#2EA39D", "#721A29", LIGHT_INK),
  makeTeam("mlb", "ATH", "Athletics", "#196B46", "#DDA82A", "#124F33", LIGHT_INK),
  makeTeam("mlb", "ATL", "Atlanta Braves", "#1E3A6A", "#C42A3E", "#142A4F", LIGHT_INK),
  makeTeam("mlb", "BAL", "Baltimore Orioles", "#D45A22", "#E6DED0", "#A64215", LIGHT_INK),
  makeTeam("mlb", "BOS", "Boston Red Sox", "#B82538", "#1F3A66", "#861A28", LIGHT_INK),
  makeTeam("mlb", "CHC", "Chicago Cubs", "#1E52A0", "#C83440", "#143B76", LIGHT_INK),
  makeTeam("mlb", "CHW", "Chicago White Sox", "#8E96A0", "#D7DCE2", "#22252A", LIGHT_INK),
  makeTeam("mlb", "CIN", "Cincinnati Reds", "#BE2636", "#E6E2DC", "#8C1B27", LIGHT_INK),
  makeTeam("mlb", "CLE", "Cleveland Guardians", "#1F3A68", "#C82D3B", "#15294C", LIGHT_INK),
  makeTeam("mlb", "COL", "Colorado Rockies", "#523B82", "#B5BDC8", "#3A295E", LIGHT_INK),
  makeTeam("mlb", "DET", "Detroit Tigers", "#1E395E", "#DA652A", "#142945", LIGHT_INK),
  makeTeam("mlb", "HOU", "Houston Astros", "#1C3B68", "#DD6628", "#132A4C", LIGHT_INK),
  makeTeam("mlb", "KC", "Kansas City Royals", "#1D56A6", "#C8A458", "#143E7A", LIGHT_INK),
  makeTeam("mlb", "LAA", "Los Angeles Angels", "#B6263A", "#A6B0BD", "#821A29", LIGHT_INK),
  makeTeam("mlb", "LAD", "Los Angeles Dodgers", "#1C59A8", "#D63A46", "#14427E", LIGHT_INK),
  makeTeam("mlb", "MIA", "Miami Marlins", "#1A8AB8", "#D93A4C", "#126285", LIGHT_INK),
  makeTeam("mlb", "MIL", "Milwaukee Brewers", "#1F3F72", "#DFAD2D", "#152E54", LIGHT_INK),
  makeTeam("mlb", "MIN", "Minnesota Twins", "#1E3D6E", "#C63142", "#142C52", LIGHT_INK),
  makeTeam("mlb", "NYM", "New York Mets", "#1D529E", "#DF6729", "#143B74", LIGHT_INK),
  makeTeam("mlb", "NYY", "New York Yankees", "#243C63", "#CBD2DC", "#182844", LIGHT_INK),
  makeTeam("mlb", "PHI", "Philadelphia Phillies", "#BF293E", "#2C5BA8", "#8B1D2C", LIGHT_INK),
  makeTeam("mlb", "PIT", "Pittsburgh Pirates", "#DDA622", "#D5D9E0", "#242118", LIGHT_INK),
  makeTeam("mlb", "SD", "San Diego Padres", "#6B4E3B", "#DFA626", "#423024", LIGHT_INK),
  makeTeam("mlb", "SEA", "Seattle Mariners", "#166D74", "#21406A", "#0F4F55", LIGHT_INK),
  makeTeam("mlb", "SF", "San Francisco Giants", "#D65A28", "#DFC9A4", "#9E3E17", LIGHT_INK),
  makeTeam("mlb", "STL", "St. Louis Cardinals", "#BC253A", "#DFA92E", "#8A1A2A", LIGHT_INK),
  makeTeam("mlb", "TB", "Tampa Bay Rays", "#214A7E", "#6BB0DE", "#16355D", LIGHT_INK),
  makeTeam("mlb", "TEX", "Texas Rangers", "#1D4D9A", "#C62D3E", "#143772", LIGHT_INK),
  makeTeam("mlb", "TOR", "Toronto Blue Jays", "#1D5CA8", "#C82D3E", "#14437C", LIGHT_INK),
  makeTeam("mlb", "WSH", "Washington Nationals", "#B42438", "#203D6E", "#821928", LIGHT_INK),
];

export const NHL_TEAMS: readonly TeamColorPalette[] = [
  makeTeam("nhl", "ANA", "Anaheim Ducks", "#D45C24", "#C2A164", "#9B4117", LIGHT_INK),
  makeTeam("nhl", "BOS", "Boston Bruins", "#DDA322", "#E4E6EB", "#242016", LIGHT_INK),
  makeTeam("nhl", "BUF", "Buffalo Sabres", "#1E4B8E", "#E2B22B", "#153668", LIGHT_INK),
  makeTeam("nhl", "CAR", "Carolina Hurricanes", "#C02536", "#C2C8D0", "#8A1926", LIGHT_INK),
  makeTeam("nhl", "CBJ", "Columbus Blue Jackets", "#1E3E72", "#C42E40", "#142D54", LIGHT_INK),
  makeTeam("nhl", "CGY", "Calgary Flames", "#C22A38", "#E3AF2E", "#8E1D28", LIGHT_INK),
  makeTeam("nhl", "CHI", "Chicago Blackhawks", "#C2263A", "#DFAA30", "#8D1B2A", LIGHT_INK),
  makeTeam("nhl", "COL", "Colorado Avalanche", "#7F2A42", "#3578A8", "#5C1E30", LIGHT_INK),
  makeTeam("nhl", "DAL", "Dallas Stars", "#157C52", "#B6C2BC", "#0F5B3C", LIGHT_INK),
  makeTeam("nhl", "DET", "Detroit Red Wings", "#C22436", "#E6E8EC", "#8E1927", LIGHT_INK),
  makeTeam("nhl", "EDM", "Edmonton Oilers", "#1E457E", "#DF6224", "#15315C", LIGHT_INK),
  makeTeam("nhl", "FLA", "Florida Panthers", "#B8263A", "#C4A05C", "#831A29", LIGHT_INK),
  makeTeam("nhl", "LAK", "Los Angeles Kings", "#8A92A0", "#DDE1E7", "#23262E", LIGHT_INK),
  makeTeam("nhl", "MIN", "Minnesota Wild", "#1B5B40", "#B52E3A", "#13432F", LIGHT_INK),
  makeTeam("nhl", "MTL", "Montreal Canadiens", "#B4273A", "#1E457C", "#821B29", LIGHT_INK),
  makeTeam("nhl", "NJD", "New Jersey Devils", "#BE2638", "#D6D9DF", "#8A1A28", LIGHT_INK),
  makeTeam("nhl", "NSH", "Nashville Predators", "#DEB02B", "#223D68", "#2B2514", LIGHT_INK),
  makeTeam("nhl", "NYI", "New York Islanders", "#1E56A4", "#DF6B28", "#153E78", LIGHT_INK),
  makeTeam("nhl", "NYR", "New York Rangers", "#1D52A6", "#C82D3E", "#143B7B", LIGHT_INK),
  makeTeam("nhl", "OTT", "Ottawa Senators", "#B82638", "#C8A458", "#841A28", LIGHT_INK),
  makeTeam("nhl", "PHI", "Philadelphia Flyers", "#D65A24", "#E6E0D6", "#9E3E16", LIGHT_INK),
  makeTeam("nhl", "PIT", "Pittsburgh Penguins", "#DFA928", "#D6DCE4", "#242117", LIGHT_INK),
  makeTeam("nhl", "SEA", "Seattle Kraken", "#1E5B74", "#70C6D4", "#144254", LIGHT_INK),
  makeTeam("nhl", "SJS", "San Jose Sharks", "#137480", "#DF742B", "#0D555E", LIGHT_INK),
  makeTeam("nhl", "STL", "St. Louis Blues", "#1D529E", "#E3B229", "#143B74", LIGHT_INK),
  makeTeam("nhl", "TBL", "Tampa Bay Lightning", "#1D509A", "#CFD8E6", "#143970", LIGHT_INK),
  makeTeam("nhl", "TOR", "Toronto Maple Leafs", "#1C4F9A", "#D3DCE8", "#143A73", LIGHT_INK),
  makeTeam("nhl", "UTA", "Utah Hockey Club", "#4A96C4", "#D8E4EC", "#1C3B50", LIGHT_INK),
  makeTeam("nhl", "VAN", "Vancouver Canucks", "#1D5296", "#1D8054", "#143A6C", LIGHT_INK),
  makeTeam("nhl", "VGK", "Vegas Golden Knights", "#B8954A", "#C4313E", "#2C2820", LIGHT_INK),
  makeTeam("nhl", "WPG", "Winnipeg Jets", "#224678", "#5A8EC4", "#173257", LIGHT_INK),
  makeTeam("nhl", "WSH", "Washington Capitals", "#B8243A", "#1E3E6E", "#841929", LIGHT_INK),
];

export const ALL_TEAM_PALETTES: readonly TeamColorPalette[] = [
  ...NFL_TEAMS,
  ...NBA_TEAMS,
  ...MLB_TEAMS,
  ...NHL_TEAMS,
];

/** Canonical lookup keyed by `${league}:${abbr}` plus flat abbr fallback. */
const TEAM_BY_LEAGUE_ABBR = new Map<string, TeamColorPalette>();
const TEAM_BY_ABBR = new Map<string, TeamColorPalette>();

for (const team of ALL_TEAM_PALETTES) {
  TEAM_BY_LEAGUE_ABBR.set(`${team.league}:${team.abbr}`, team);
  if (!TEAM_BY_ABBR.has(team.abbr)) {
    TEAM_BY_ABBR.set(team.abbr, team);
  }
}

const ABBR_ALIASES: Readonly<Record<string, string>> = {
  JAC: "JAX",
  LA: "LAR",
  LVR: "LV",
  OAK: "ATH",
  WSH_NFL: "WAS",
  WAS_MLB: "WSH",
  WAS_NHL: "WSH",
  AZ: "ARI",
  CWS: "CHW",
  KCR: "KC",
  SDP: "SD",
  SFG: "SF",
  TBR: "TB",
  GS: "GSW",
  NO: "NOP",
  NY: "NYK",
  SA: "SAS",
  PHO: "PHX",
  UTH: "UTA",
  NJ: "NJD",
  SJ: "SJS",
  TB_NHL: "TBL",
  LA_NHL: "LAK",
  ARI_NHL: "UTA",
};

const LEAGUE_FALLBACK_PALETTE: Readonly<Record<LeagueId, TeamColorPalette>> = {
  nfl: makeTeam("nfl", "NFL", "NFL Slate", "#10B981", "#F59E0B", "#0F4C3A", LIGHT_INK),
  nba: makeTeam("nba", "NBA", "NBA Slate", "#F97316", "#EF4444", "#8A3612", LIGHT_INK),
  mlb: makeTeam("mlb", "MLB", "MLB Slate", "#3B82F6", "#E11D48", "#18428A", LIGHT_INK),
  nhl: makeTeam("nhl", "NHL", "NHL Slate", "#06B6D4", "#8B5CF6", "#0D5566", LIGHT_INK),
};

export const NEUTRAL_EDITORIAL_PALETTE: TeamColorPalette = {
  abbr: "TDI",
  league: "nfl",
  name: "TugDaddyIntel",
  primary: "#EAB308",
  secondary: "#94A3B8",
  stubBg: "#EAB308",
  textOnStub: DARK_INK,
  glowRgb: "234, 179, 8",
};

export function getTeamPalette(
  teamAbbr?: string | null,
  leagueId?: LeagueId | "all" | null
): TeamColorPalette {
  const norm = (teamAbbr ?? "").trim().toUpperCase();
  const league = leagueId && leagueId !== "all" ? leagueId : null;

  if (norm && league) {
    const leagueScopedAlias = ABBR_ALIASES[`${norm}_${league.toUpperCase()}`];
    const targetAbbr = leagueScopedAlias ?? ABBR_ALIASES[norm] ?? norm;
    const exact =
      TEAM_BY_LEAGUE_ABBR.get(`${league}:${norm}`) ??
      TEAM_BY_LEAGUE_ABBR.get(`${league}:${targetAbbr}`);
    if (exact) return exact;
  }

  if (norm) {
    const aliased = ABBR_ALIASES[norm] ?? norm;
    const flat = TEAM_BY_ABBR.get(norm) ?? TEAM_BY_ABBR.get(aliased);
    if (flat) return flat;
  }

  if (league) return LEAGUE_FALLBACK_PALETTE[league];
  return NEUTRAL_EDITORIAL_PALETTE;
}

/** Extract clean 2-letter player monogram (e.g. "Jahmyr Gibbs" -> "JG", "Ja'Marr Chase" -> "JC"). */
export function getPlayerMonogram(name?: string | null): string {
  const cleaned = (name ?? "")
    .replace(/[^A-Za-z\s'-]/g, " ")
    .trim();
  if (!cleaned) return "TD";
  const suffixes = new Set(["JR", "SR", "II", "III", "IV", "V"]);
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length > 0 && !suffixes.has(t.toUpperCase()));
  if (tokens.length === 0) return "TD";
  if (tokens.length === 1) return tokens[0]!.slice(0, 2).toUpperCase();
  const first = tokens[0]![0] ?? "T";
  const last = tokens[tokens.length - 1]![0] ?? "D";
  return `${first}${last}`.toUpperCase();
}
