"""Static multi-sport team and roster catalog for deterministic replay mode.

Defines 8 teams and 48 named players per league across NFL, NBA, MLB, and NHL
(32 teams, 192 players total), including venue metadata, injury statuses
(at least one ``OUT`` and one ``QUESTIONABLE`` per league), zero-game rookies,
and sparse-sample players for numerical edge-case verification.
"""

from __future__ import annotations

from dataclasses import dataclass

from backend.db.repository import PlayerRecord, TeamRecord
from contracts.models import LeagueId, RosterStatus


@dataclass(frozen=True)
class TeamSpec:
    """Compact blueprint for constructing a replay ``TeamRecord``."""

    abbr: str
    city: str
    name: str
    conference: str
    division: str
    venue_name: str
    altitude_ft: int
    is_dome: bool
    primary_color: str
    secondary_color: str
    off_rating_bias: float
    def_rating_bias: float
    park_factor: float = 100.0
    is_retractable: bool = False


@dataclass(frozen=True)
class PlayerSpec:
    """Compact blueprint for constructing a replay ``PlayerRecord``."""

    slot: str
    full_name: str
    position: str
    jersey: str
    status: RosterStatus = "ACTIVE_VERIFIED"
    handedness: str = "R"
    role: str = "starter"  # starter | star | secondary | sparse | rookie_zero | injured_out
    skill_mult: float = 1.0


NFL_TEAMS: tuple[TeamSpec, ...] = (
    TeamSpec(
        "KC",
        "Kansas City",
        "Chiefs",
        "AFC",
        "AFC West",
        "GEHA Field at Arrowhead Stadium",
        880,
        False,
        "#E31837",
        "#FFB81C",
        2.8,
        1.4,
    ),
    TeamSpec(
        "BUF",
        "Buffalo",
        "Bills",
        "AFC",
        "AFC East",
        "Highmark Stadium",
        600,
        False,
        "#00338D",
        "#C60C30",
        2.6,
        1.2,
    ),
    TeamSpec(
        "DET",
        "Detroit",
        "Lions",
        "NFC",
        "NFC North",
        "Ford Field",
        600,
        True,
        "#0076B6",
        "#B0B7BC",
        3.6,
        0.8,
    ),
    TeamSpec(
        "BAL",
        "Baltimore",
        "Ravens",
        "AFC",
        "AFC North",
        "M&T Bank Stadium",
        30,
        False,
        "#241773",
        "#9E7C0C",
        2.9,
        1.8,
    ),
    TeamSpec(
        "SF",
        "San Francisco",
        "49ers",
        "NFC",
        "NFC West",
        "Levi's Stadium",
        45,
        False,
        "#AA0000",
        "#B3995D",
        1.8,
        1.5,
    ),
    TeamSpec(
        "CIN",
        "Cincinnati",
        "Bengals",
        "AFC",
        "AFC North",
        "Paycor Stadium",
        480,
        False,
        "#FB4F14",
        "#000000",
        2.1,
        -2.4,
    ),
    TeamSpec(
        "MIN",
        "Minnesota",
        "Vikings",
        "NFC",
        "NFC North",
        "U.S. Bank Stadium",
        830,
        True,
        "#4F2683",
        "#FFC62F",
        2.0,
        1.1,
    ),
    TeamSpec(
        "DEN",
        "Denver",
        "Broncos",
        "AFC",
        "AFC West",
        "Empower Field at Mile High",
        5280,
        False,
        "#FB4F14",
        "#002244",
        -1.1,
        -3.2,
    ),
)

NFL_ROSTERS: dict[str, tuple[PlayerSpec, ...]] = {
    "KC": (
        PlayerSpec("qb1", "Patrick Mahomes", "QB", "15", role="star", skill_mult=1.12),
        PlayerSpec("rb1", "Isiah Pacheco", "RB", "10", role="starter", skill_mult=1.02),
        PlayerSpec("wr1", "Rashee Rice", "WR", "4", role="star", skill_mult=1.14),
        PlayerSpec("wr2", "Xavier Worthy", "WR", "1", role="secondary", skill_mult=0.92),
        PlayerSpec("te1", "Travis Kelce", "TE", "87", role="starter", skill_mult=1.12),
        PlayerSpec(
            "wr3", "Skyy Moore", "WR", "24", status="QUESTIONABLE", role="sparse", skill_mult=0.68
        ),
    ),
    "BUF": (
        PlayerSpec("qb1", "Josh Allen", "QB", "17", role="star", skill_mult=1.15),
        PlayerSpec("rb1", "James Cook", "RB", "4", role="star", skill_mult=1.12),
        PlayerSpec("wr1", "Khalil Shakir", "WR", "10", role="starter", skill_mult=1.05),
        PlayerSpec("wr2", "Keon Coleman", "WR", "0", role="secondary", skill_mult=0.90),
        PlayerSpec("te1", "Dalton Kincaid", "TE", "86", role="starter", skill_mult=1.04),
        PlayerSpec("rb2", "Ray Davis", "RB", "22", role="sparse", skill_mult=0.72),
    ),
    "DET": (
        PlayerSpec("qb1", "Jared Goff", "QB", "16", role="star", skill_mult=1.14),
        PlayerSpec("rb1", "Jahmyr Gibbs", "RB", "26", role="star", skill_mult=1.16),
        PlayerSpec("wr1", "Amon-Ra St. Brown", "WR", "14", role="star", skill_mult=1.22),
        PlayerSpec("wr2", "Jameson Williams", "WR", "9", role="secondary", skill_mult=0.96),
        PlayerSpec("te1", "Sam LaPorta", "TE", "87", role="starter", skill_mult=1.08),
        PlayerSpec("wr3", "Isaac TeSlaa", "WR", "18", role="rookie_zero", skill_mult=0.60),
    ),
    "BAL": (
        PlayerSpec("qb1", "Lamar Jackson", "QB", "8", role="star", skill_mult=1.10),
        PlayerSpec("rb1", "Derrick Henry", "RB", "22", role="star", skill_mult=1.20),
        PlayerSpec("wr1", "Zay Flowers", "WR", "4", role="starter", skill_mult=1.06),
        PlayerSpec("wr2", "Rashod Bateman", "WR", "7", role="secondary", skill_mult=0.88),
        PlayerSpec("te1", "Mark Andrews", "TE", "89", role="starter", skill_mult=1.06),
        PlayerSpec("te2", "Isaiah Likely", "TE", "80", role="starter", skill_mult=0.84),
    ),
    "SF": (
        PlayerSpec("qb1", "Brock Purdy", "QB", "13", role="starter", skill_mult=1.04),
        PlayerSpec(
            "rb1",
            "Christian McCaffrey",
            "RB",
            "23",
            status="OUT",
            role="injured_out",
            skill_mult=1.18,
        ),
        PlayerSpec("wr1", "Brandon Aiyuk", "WR", "11", role="starter", skill_mult=1.05),
        PlayerSpec("wr2", "Ricky Pearsall", "WR", "1", role="secondary", skill_mult=0.92),
        PlayerSpec("te1", "George Kittle", "TE", "85", role="star", skill_mult=1.15),
        PlayerSpec("rb2", "Jordan Mason", "RB", "24", role="starter", skill_mult=1.04),
    ),
    "CIN": (
        PlayerSpec("qb1", "Joe Burrow", "QB", "9", role="star", skill_mult=1.14),
        PlayerSpec("rb1", "Chase Brown", "RB", "30", role="starter", skill_mult=1.02),
        PlayerSpec("wr1", "Ja'Marr Chase", "WR", "1", role="star", skill_mult=1.24),
        PlayerSpec("wr2", "Tee Higgins", "WR", "5", role="secondary", skill_mult=1.06),
        PlayerSpec("te1", "Mike Gesicki", "TE", "88", role="starter", skill_mult=0.94),
        PlayerSpec("wr3", "Andrei Iosivas", "WR", "80", role="starter", skill_mult=0.78),
    ),
    "MIN": (
        PlayerSpec("qb1", "J.J. McCarthy", "QB", "9", role="starter", skill_mult=1.02),
        PlayerSpec("rb1", "Aaron Jones", "RB", "33", role="starter", skill_mult=1.04),
        PlayerSpec("wr1", "Justin Jefferson", "WR", "18", role="star", skill_mult=1.24),
        PlayerSpec("wr2", "Jordan Addison", "WR", "3", role="secondary", skill_mult=1.00),
        PlayerSpec("te1", "T.J. Hockenson", "TE", "87", role="starter", skill_mult=1.06),
        PlayerSpec("wr3", "Jalen Nailor", "WR", "83", role="starter", skill_mult=0.76),
    ),
    "DEN": (
        PlayerSpec("qb1", "Bo Nix", "QB", "10", role="starter", skill_mult=0.94),
        PlayerSpec("rb1", "Javonte Williams", "RB", "33", role="starter", skill_mult=0.92),
        PlayerSpec("wr1", "Courtland Sutton", "WR", "14", role="starter", skill_mult=1.02),
        PlayerSpec("wr2", "Marvin Mims Jr.", "WR", "19", role="secondary", skill_mult=0.84),
        PlayerSpec("te1", "Adam Trautman", "TE", "82", role="starter", skill_mult=0.80),
        PlayerSpec("wr3", "Troy Franklin", "WR", "16", role="starter", skill_mult=0.78),
    ),
}

NBA_TEAMS: tuple[TeamSpec, ...] = (
    TeamSpec(
        "BOS",
        "Boston",
        "Celtics",
        "Eastern",
        "Atlantic",
        "TD Garden",
        20,
        True,
        "#007A33",
        "#BA9653",
        3.2,
        2.4,
    ),
    TeamSpec(
        "OKC",
        "Oklahoma City",
        "Thunder",
        "Western",
        "Northwest",
        "Paycom Center",
        1200,
        True,
        "#007AC1",
        "#EF3B24",
        3.5,
        2.8,
    ),
    TeamSpec(
        "DEN",
        "Denver",
        "Nuggets",
        "Western",
        "Northwest",
        "Ball Arena",
        5280,
        True,
        "#0E2240",
        "#FEC524",
        2.9,
        0.9,
    ),
    TeamSpec(
        "NYK",
        "New York",
        "Knicks",
        "Eastern",
        "Atlantic",
        "Madison Square Garden",
        35,
        True,
        "#006BB6",
        "#F58426",
        2.2,
        1.6,
    ),
    TeamSpec(
        "DAL",
        "Dallas",
        "Mavericks",
        "Western",
        "Southwest",
        "American Airlines Center",
        430,
        True,
        "#00538C",
        "#B8C4CA",
        2.5,
        0.2,
    ),
    TeamSpec(
        "MIN",
        "Minnesota",
        "Timberwolves",
        "Western",
        "Northwest",
        "Target Center",
        830,
        True,
        "#0C2340",
        "#78BE20",
        1.5,
        2.2,
    ),
    TeamSpec(
        "LAL",
        "Los Angeles",
        "Lakers",
        "Western",
        "Pacific",
        "Crypto.com Arena",
        285,
        True,
        "#552583",
        "#FDB927",
        0.4,
        -3.1,
    ),
    TeamSpec(
        "IND",
        "Indiana",
        "Pacers",
        "Eastern",
        "Central",
        "Gainbridge Fieldhouse",
        715,
        True,
        "#002D62",
        "#FDBB30",
        3.9,
        -1.8,
    ),
)

NBA_ROSTERS: dict[str, tuple[PlayerSpec, ...]] = {
    "BOS": (
        PlayerSpec("sf1", "Jayson Tatum", "SF", "0", role="star", skill_mult=1.18),
        PlayerSpec("sg1", "Jaylen Brown", "SG", "7", role="secondary", skill_mult=1.10),
        PlayerSpec("pg1", "Derrick White", "PG", "9", role="starter", skill_mult=0.96),
        PlayerSpec(
            "c1", "Kristaps Porzingis", "C", "8", status="OUT", role="injured_out", skill_mult=1.08
        ),
        PlayerSpec("pf1", "Al Horford", "PF", "42", role="starter", skill_mult=0.86),
        PlayerSpec("sg2", "Payton Pritchard", "SG", "11", role="starter", skill_mult=0.88),
    ),
    "OKC": (
        PlayerSpec("pg1", "Shai Gilgeous-Alexander", "PG", "2", role="star", skill_mult=1.26),
        PlayerSpec("sf1", "Jalen Williams", "SF", "8", role="secondary", skill_mult=1.08),
        PlayerSpec("c1", "Chet Holmgren", "C", "7", role="starter", skill_mult=1.06),
        PlayerSpec("sg1", "Luguentz Dort", "SG", "5", role="starter", skill_mult=0.86),
        PlayerSpec("pf1", "Isaiah Hartenstein", "PF", "55", role="starter", skill_mult=0.90),
        PlayerSpec("pg2", "Nikola Topic", "PG", "44", role="rookie_zero", skill_mult=0.65),
    ),
    "DEN": (
        PlayerSpec("c1", "Nikola Jokic", "C", "15", role="star", skill_mult=1.28),
        PlayerSpec("pg1", "Jamal Murray", "PG", "27", role="secondary", skill_mult=1.06),
        PlayerSpec("sf1", "Michael Porter Jr.", "SF", "1", role="starter", skill_mult=0.98),
        PlayerSpec("pf1", "Aaron Gordon", "PF", "32", role="starter", skill_mult=0.94),
        PlayerSpec("sg1", "Christian Braun", "SG", "0", role="starter", skill_mult=0.86),
        PlayerSpec("pg2", "Russell Westbrook", "PG", "4", role="sparse", skill_mult=0.80),
    ),
    "NYK": (
        PlayerSpec("pg1", "Jalen Brunson", "PG", "11", role="star", skill_mult=1.18),
        PlayerSpec("c1", "Karl-Anthony Towns", "C", "32", role="secondary", skill_mult=1.14),
        PlayerSpec("sf1", "OG Anunoby", "SF", "8", role="starter", skill_mult=0.96),
        PlayerSpec("sg1", "Mikal Bridges", "SG", "25", role="starter", skill_mult=0.98),
        PlayerSpec("pf1", "Josh Hart", "PF", "3", role="starter", skill_mult=0.92),
        PlayerSpec("pg2", "Miles McBride", "PG", "2", role="starter", skill_mult=0.80),
    ),
    "DAL": (
        PlayerSpec("pg1", "Luka Doncic", "PG", "77", role="star", skill_mult=1.26),
        PlayerSpec("sg1", "Kyrie Irving", "SG", "11", role="secondary", skill_mult=1.12),
        PlayerSpec("sf1", "Klay Thompson", "SF", "31", role="starter", skill_mult=0.92),
        PlayerSpec("pf1", "P.J. Washington", "PF", "25", role="starter", skill_mult=0.90),
        PlayerSpec(
            "c1",
            "Dereck Lively II",
            "C",
            "2",
            status="QUESTIONABLE",
            role="starter",
            skill_mult=0.88,
        ),
        PlayerSpec("c2", "Daniel Gafford", "C", "21", role="starter", skill_mult=0.88),
    ),
    "MIN": (
        PlayerSpec("sg1", "Anthony Edwards", "SG", "5", role="star", skill_mult=1.20),
        PlayerSpec("pf1", "Julius Randle", "PF", "30", role="secondary", skill_mult=1.06),
        PlayerSpec("c1", "Rudy Gobert", "C", "27", role="starter", skill_mult=0.96),
        PlayerSpec("sf1", "Jaden McDaniels", "SF", "3", role="starter", skill_mult=0.88),
        PlayerSpec("pg1", "Mike Conley", "PG", "10", role="starter", skill_mult=0.84),
        PlayerSpec("c2", "Naz Reid", "C", "11", role="starter", skill_mult=0.96),
    ),
    "LAL": (
        PlayerSpec("pf1", "LeBron James", "PF", "23", role="star", skill_mult=1.14),
        PlayerSpec("c1", "Anthony Davis", "C", "3", role="secondary", skill_mult=1.16),
        PlayerSpec("sg1", "Austin Reaves", "SG", "15", role="starter", skill_mult=0.96),
        PlayerSpec("pg1", "D'Angelo Russell", "PG", "1", role="starter", skill_mult=0.90),
        PlayerSpec("sf1", "Rui Hachimura", "SF", "28", role="starter", skill_mult=0.88),
        PlayerSpec("sg2", "Dalton Knecht", "SG", "4", role="starter", skill_mult=0.84),
    ),
    "IND": (
        PlayerSpec("pg1", "Tyrese Haliburton", "PG", "0", role="star", skill_mult=1.16),
        PlayerSpec("pf1", "Pascal Siakam", "PF", "43", role="secondary", skill_mult=1.10),
        PlayerSpec("c1", "Myles Turner", "C", "33", role="starter", skill_mult=0.98),
        PlayerSpec("sg1", "Andrew Nembhard", "SG", "2", role="starter", skill_mult=0.88),
        PlayerSpec("sf1", "Aaron Nesmith", "SF", "23", role="starter", skill_mult=0.88),
        PlayerSpec("sg2", "Bennedict Mathurin", "SG", "00", role="starter", skill_mult=0.94),
    ),
}

MLB_TEAMS: tuple[TeamSpec, ...] = (
    TeamSpec(
        "LAD",
        "Los Angeles",
        "Dodgers",
        "National",
        "NL West",
        "Dodger Stadium",
        515,
        False,
        "#005A9C",
        "#EF3E42",
        3.6,
        2.1,
        park_factor=100.0,
    ),
    TeamSpec(
        "NYY",
        "New York",
        "Yankees",
        "American",
        "AL East",
        "Yankee Stadium",
        55,
        False,
        "#003087",
        "#E4002C",
        3.1,
        1.6,
        park_factor=103.0,
    ),
    TeamSpec(
        "ATL",
        "Atlanta",
        "Braves",
        "National",
        "NL East",
        "Truist Park",
        1050,
        False,
        "#CE1141",
        "#13274F",
        2.7,
        1.9,
        park_factor=101.0,
    ),
    TeamSpec(
        "PHI",
        "Philadelphia",
        "Phillies",
        "National",
        "NL East",
        "Citizens Bank Park",
        20,
        False,
        "#E81828",
        "#002D72",
        2.9,
        1.5,
        park_factor=104.0,
    ),
    TeamSpec(
        "COL",
        "Colorado",
        "Rockies",
        "National",
        "NL West",
        "Coors Field",
        5280,
        False,
        "#33006F",
        "#C4CED4",
        -1.4,
        -3.5,
        park_factor=114.0,
    ),
    TeamSpec(
        "CHC",
        "Chicago",
        "Cubs",
        "National",
        "NL Central",
        "Wrigley Field",
        595,
        False,
        "#0E3386",
        "#CC3433",
        1.2,
        0.8,
        park_factor=104.0,
    ),
    TeamSpec(
        "HOU",
        "Houston",
        "Astros",
        "American",
        "AL West",
        "Daikin Park",
        45,
        True,
        "#002D62",
        "#EB6E1F",
        2.3,
        1.7,
        park_factor=100.0,
        is_retractable=True,
    ),
    TeamSpec(
        "ARI",
        "Arizona",
        "Diamondbacks",
        "National",
        "NL West",
        "Chase Field",
        1085,
        True,
        "#A71930",
        "#E3D4AD",
        2.0,
        0.9,
        park_factor=101.0,
        is_retractable=True,
    ),
)

MLB_ROSTERS: dict[str, tuple[PlayerSpec, ...]] = {
    "LAD": (
        PlayerSpec("sp1", "Tyler Glasnow", "SP", "31", role="star", skill_mult=1.18),
        PlayerSpec(
            "dh1", "Shohei Ohtani", "DH", "17", handedness="L", role="star", skill_mult=1.28
        ),
        PlayerSpec("ss1", "Mookie Betts", "SS", "50", role="secondary", skill_mult=1.14),
        PlayerSpec(
            "1b1", "Freddie Freeman", "1B", "5", handedness="L", role="starter", skill_mult=1.14
        ),
        PlayerSpec("of1", "Teoscar Hernandez", "OF", "37", role="starter", skill_mult=1.04),
        PlayerSpec("3b1", "Max Muncy", "3B", "13", handedness="L", role="sparse", skill_mult=0.96),
    ),
    "NYY": (
        PlayerSpec("sp1", "Gerrit Cole", "SP", "45", role="star", skill_mult=1.16),
        PlayerSpec("of1", "Aaron Judge", "OF", "99", role="star", skill_mult=1.26),
        PlayerSpec(
            "of2", "Juan Soto", "OF", "22", handedness="L", role="secondary", skill_mult=1.18
        ),
        PlayerSpec(
            "dh1",
            "Giancarlo Stanton",
            "DH",
            "27",
            status="OUT",
            role="injured_out",
            skill_mult=1.08,
        ),
        PlayerSpec("ss1", "Anthony Volpe", "SS", "11", role="starter", skill_mult=0.94),
        PlayerSpec(
            "3b1", "Jazz Chisholm Jr.", "3B", "13", handedness="L", role="starter", skill_mult=1.00
        ),
    ),
    "ATL": (
        PlayerSpec("sp1", "Chris Sale", "SP", "51", handedness="L", role="star", skill_mult=1.22),
        PlayerSpec("of1", "Ronald Acuna Jr.", "OF", "13", role="star", skill_mult=1.20),
        PlayerSpec(
            "1b1", "Matt Olson", "1B", "28", handedness="L", role="secondary", skill_mult=1.10
        ),
        PlayerSpec("3b1", "Austin Riley", "3B", "27", role="starter", skill_mult=1.08),
        PlayerSpec("dh1", "Marcell Ozuna", "DH", "20", role="starter", skill_mult=1.12),
        PlayerSpec(
            "2b1", "Ozzie Albies", "2B", "1", handedness="S", role="starter", skill_mult=1.02
        ),
    ),
    "PHI": (
        PlayerSpec("sp1", "Zack Wheeler", "SP", "45", role="star", skill_mult=1.20),
        PlayerSpec("1b1", "Bryce Harper", "1B", "3", handedness="L", role="star", skill_mult=1.20),
        PlayerSpec(
            "dh1", "Kyle Schwarber", "DH", "12", handedness="L", role="secondary", skill_mult=1.12
        ),
        PlayerSpec("ss1", "Trea Turner", "SS", "7", role="starter", skill_mult=1.08),
        PlayerSpec("3b1", "Alec Bohm", "3B", "28", role="starter", skill_mult=1.02),
        PlayerSpec(
            "of1",
            "Justin Crawford",
            "OF",
            "29",
            handedness="L",
            role="rookie_zero",
            skill_mult=0.70,
        ),
    ),
    "COL": (
        PlayerSpec(
            "sp1", "Kyle Freeland", "SP", "21", handedness="L", role="starter", skill_mult=0.74
        ),
        PlayerSpec("ss1", "Ezequiel Tovar", "SS", "14", role="star", skill_mult=1.02),
        PlayerSpec("of1", "Brenton Doyle", "OF", "9", role="secondary", skill_mult=0.98),
        PlayerSpec(
            "3b1", "Ryan McMahon", "3B", "24", handedness="L", role="starter", skill_mult=0.98
        ),
        PlayerSpec(
            "1b1", "Michael Toglia", "1B", "4", handedness="S", role="starter", skill_mult=0.94
        ),
        PlayerSpec(
            "dh1", "Charlie Blackmon", "DH", "19", handedness="L", role="starter", skill_mult=0.88
        ),
    ),
    "CHC": (
        PlayerSpec(
            "sp1", "Shota Imanaga", "SP", "18", handedness="L", role="star", skill_mult=1.12
        ),
        PlayerSpec(
            "of1", "Cody Bellinger", "OF", "24", handedness="L", role="star", skill_mult=1.06
        ),
        PlayerSpec("dh1", "Seiya Suzuki", "DH", "27", role="secondary", skill_mult=1.08),
        PlayerSpec("of2", "Ian Happ", "OF", "8", handedness="S", role="starter", skill_mult=1.02),
        PlayerSpec("ss1", "Dansby Swanson", "SS", "7", role="starter", skill_mult=0.96),
        PlayerSpec(
            "2b1", "Nico Hoerner", "2B", "2", status="QUESTIONABLE", role="starter", skill_mult=0.96
        ),
    ),
    "HOU": (
        PlayerSpec(
            "sp1", "Framber Valdez", "SP", "59", handedness="L", role="star", skill_mult=1.12
        ),
        PlayerSpec(
            "dh1", "Yordan Alvarez", "DH", "44", handedness="L", role="star", skill_mult=1.22
        ),
        PlayerSpec(
            "of1", "Kyle Tucker", "OF", "30", handedness="L", role="secondary", skill_mult=1.16
        ),
        PlayerSpec("2b1", "Jose Altuve", "2B", "27", role="starter", skill_mult=1.08),
        PlayerSpec("3b1", "Alex Bregman", "3B", "2", role="starter", skill_mult=1.04),
        PlayerSpec("ss1", "Jeremy Pena", "SS", "3", role="starter", skill_mult=0.96),
    ),
    "ARI": (
        PlayerSpec("sp1", "Zac Gallen", "SP", "23", role="star", skill_mult=1.12),
        PlayerSpec("2b1", "Ketel Marte", "2B", "4", handedness="S", role="star", skill_mult=1.16),
        PlayerSpec(
            "of1", "Corbin Carroll", "OF", "7", handedness="L", role="secondary", skill_mult=1.10
        ),
        PlayerSpec("1b1", "Christian Walker", "1B", "53", role="starter", skill_mult=1.08),
        PlayerSpec("of2", "Lourdes Gurriel Jr.", "OF", "12", role="starter", skill_mult=1.00),
        PlayerSpec("3b1", "Eugenio Suarez", "3B", "28", role="starter", skill_mult=1.02),
    ),
}

NHL_TEAMS: tuple[TeamSpec, ...] = (
    TeamSpec(
        "EDM",
        "Edmonton",
        "Oilers",
        "Western",
        "Pacific",
        "Rogers Place",
        2200,
        True,
        "#041E42",
        "#FF4C00",
        3.4,
        0.8,
    ),
    TeamSpec(
        "COL",
        "Colorado",
        "Avalanche",
        "Western",
        "Central",
        "Ball Arena",
        5280,
        True,
        "#6F263D",
        "#236192",
        3.3,
        0.9,
    ),
    TeamSpec(
        "FLA",
        "Florida",
        "Panthers",
        "Eastern",
        "Atlantic",
        "Amerant Bank Arena",
        15,
        True,
        "#041E42",
        "#C8102E",
        2.7,
        2.4,
    ),
    TeamSpec(
        "NYR",
        "New York",
        "Rangers",
        "Eastern",
        "Metropolitan",
        "Madison Square Garden",
        35,
        True,
        "#0038A8",
        "#CE1126",
        2.4,
        2.1,
    ),
    TeamSpec(
        "TOR",
        "Toronto",
        "Maple Leafs",
        "Eastern",
        "Atlantic",
        "Scotiabank Arena",
        250,
        True,
        "#00205B",
        "#FFFFFF",
        2.9,
        1.0,
    ),
    TeamSpec(
        "DAL",
        "Dallas",
        "Stars",
        "Western",
        "Central",
        "American Airlines Center",
        430,
        True,
        "#006847",
        "#8F8F8C",
        2.5,
        2.2,
    ),
    TeamSpec(
        "CAR",
        "Carolina",
        "Hurricanes",
        "Eastern",
        "Metropolitan",
        "Lenovo Center",
        315,
        True,
        "#CC0000",
        "#000000",
        3.8,
        2.3,
    ),
    TeamSpec(
        "VGK",
        "Vegas",
        "Golden Knights",
        "Western",
        "Pacific",
        "T-Mobile Arena",
        2000,
        True,
        "#B4975A",
        "#333F42",
        0.9,
        -2.9,
    ),
)

NHL_ROSTERS: dict[str, tuple[PlayerSpec, ...]] = {
    "EDM": (
        PlayerSpec("g1", "Stuart Skinner", "G", "74", role="starter", skill_mult=1.00),
        PlayerSpec("c1", "Connor McDavid", "C", "97", handedness="L", role="star", skill_mult=1.28),
        PlayerSpec(
            "c2", "Leon Draisaitl", "C", "29", handedness="L", role="secondary", skill_mult=1.20
        ),
        PlayerSpec("lw1", "Zach Hyman", "LW", "18", role="starter", skill_mult=1.08),
        PlayerSpec("d1", "Evan Bouchard", "D", "2", role="starter", skill_mult=1.10),
        PlayerSpec("rw1", "Matthew Savoie", "RW", "22", role="rookie_zero", skill_mult=0.68),
    ),
    "COL": (
        PlayerSpec("g1", "Alexandar Georgiev", "G", "40", role="starter", skill_mult=0.96),
        PlayerSpec("c1", "Nathan MacKinnon", "C", "29", role="star", skill_mult=1.28),
        PlayerSpec(
            "rw1", "Mikko Rantanen", "RW", "96", handedness="L", role="secondary", skill_mult=1.18
        ),
        PlayerSpec("d1", "Cale Makar", "D", "8", role="star", skill_mult=1.22),
        PlayerSpec(
            "lw1", "Artturi Lehkonen", "LW", "62", handedness="L", role="starter", skill_mult=0.98
        ),
        PlayerSpec(
            "c2", "Casey Mittelstadt", "C", "37", handedness="L", role="starter", skill_mult=0.94
        ),
    ),
    "FLA": (
        PlayerSpec("g1", "Sergei Bobrovsky", "G", "72", role="star", skill_mult=1.12),
        PlayerSpec(
            "c1", "Aleksander Barkov", "C", "16", handedness="L", role="star", skill_mult=1.14
        ),
        PlayerSpec("rw1", "Sam Reinhart", "RW", "13", role="secondary", skill_mult=1.16),
        PlayerSpec(
            "lw1", "Matthew Tkachuk", "LW", "19", handedness="L", role="star", skill_mult=1.16
        ),
        PlayerSpec(
            "d1", "Gustav Forsling", "D", "42", handedness="L", role="starter", skill_mult=1.02
        ),
        PlayerSpec("c2", "Sam Bennett", "C", "9", handedness="L", role="sparse", skill_mult=0.96),
    ),
    "NYR": (
        PlayerSpec("g1", "Igor Shesterkin", "G", "31", role="star", skill_mult=1.22),
        PlayerSpec("lw1", "Artemi Panarin", "LW", "10", role="star", skill_mult=1.22),
        PlayerSpec("c1", "Mika Zibanejad", "C", "93", role="secondary", skill_mult=1.08),
        PlayerSpec("c2", "Vincent Trocheck", "C", "16", role="starter", skill_mult=1.04),
        PlayerSpec("d1", "Adam Fox", "D", "23", role="star", skill_mult=1.12),
        PlayerSpec(
            "lw2",
            "Chris Kreider",
            "LW",
            "20",
            handedness="L",
            status="QUESTIONABLE",
            role="starter",
            skill_mult=1.02,
        ),
    ),
    "TOR": (
        PlayerSpec("g1", "Joseph Woll", "G", "60", role="starter", skill_mult=1.06),
        PlayerSpec(
            "c1", "Auston Matthews", "C", "34", handedness="L", role="star", skill_mult=1.26
        ),
        PlayerSpec("rw1", "William Nylander", "RW", "88", role="secondary", skill_mult=1.16),
        PlayerSpec("rw2", "Mitch Marner", "RW", "16", role="star", skill_mult=1.14),
        PlayerSpec(
            "d1", "Morgan Rielly", "D", "44", handedness="L", role="starter", skill_mult=1.02
        ),
        PlayerSpec(
            "c2", "John Tavares", "C", "91", handedness="L", role="starter", skill_mult=1.02
        ),
    ),
    "DAL": (
        PlayerSpec("g1", "Jake Oettinger", "G", "29", role="star", skill_mult=1.14),
        PlayerSpec(
            "lw1", "Jason Robertson", "LW", "21", handedness="L", role="star", skill_mult=1.14
        ),
        PlayerSpec(
            "c1", "Roope Hintz", "C", "24", handedness="L", role="secondary", skill_mult=1.08
        ),
        PlayerSpec("c2", "Wyatt Johnston", "C", "53", role="starter", skill_mult=1.06),
        PlayerSpec("d1", "Miro Heiskanen", "D", "4", handedness="L", role="star", skill_mult=1.10),
        PlayerSpec(
            "rw1", "Tyler Seguin", "RW", "91", status="OUT", role="injured_out", skill_mult=1.00
        ),
    ),
    "CAR": (
        PlayerSpec("g1", "Pyotr Kochetkov", "G", "52", role="starter", skill_mult=1.08),
        PlayerSpec("c1", "Sebastian Aho", "C", "20", handedness="L", role="star", skill_mult=1.16),
        PlayerSpec(
            "rw1",
            "Andrei Svechnikov",
            "RW",
            "37",
            handedness="L",
            role="secondary",
            skill_mult=1.12,
        ),
        PlayerSpec("rw2", "Seth Jarvis", "RW", "24", role="starter", skill_mult=1.08),
        PlayerSpec(
            "d1", "Shayne Gostisbehere", "D", "4", handedness="L", role="starter", skill_mult=1.04
        ),
        PlayerSpec("c2", "Martin Necas", "C", "88", role="starter", skill_mult=1.10),
    ),
    "VGK": (
        PlayerSpec("g1", "Adin Hill", "G", "33", role="starter", skill_mult=0.76),
        PlayerSpec("c1", "Jack Eichel", "C", "9", role="star", skill_mult=1.16),
        PlayerSpec("rw1", "Mark Stone", "RW", "61", role="secondary", skill_mult=1.06),
        PlayerSpec("c2", "Tomas Hertl", "C", "48", handedness="L", role="starter", skill_mult=1.02),
        PlayerSpec(
            "d1", "Shea Theodore", "D", "27", handedness="L", role="starter", skill_mult=1.04
        ),
        PlayerSpec("lw1", "Ivan Barbashev", "LW", "49", role="starter", skill_mult=0.96),
    ),
}

LEAGUE_TEAM_SPECS: dict[LeagueId, tuple[TeamSpec, ...]] = {
    "nfl": NFL_TEAMS,
    "nba": NBA_TEAMS,
    "mlb": MLB_TEAMS,
    "nhl": NHL_TEAMS,
}

LEAGUE_ROSTER_SPECS: dict[LeagueId, dict[str, tuple[PlayerSpec, ...]]] = {
    "nfl": NFL_ROSTERS,
    "nba": NBA_ROSTERS,
    "mlb": MLB_ROSTERS,
    "nhl": NHL_ROSTERS,
}


def build_league_teams_and_players(
    league_id: LeagueId,
) -> tuple[list[TeamRecord], list[PlayerRecord], dict[str, TeamSpec], dict[str, PlayerSpec]]:
    """Construct validated ``TeamRecord`` and ``PlayerRecord`` lists for ``league_id``."""
    team_specs = LEAGUE_TEAM_SPECS[league_id]
    roster_map = LEAGUE_ROSTER_SPECS[league_id]

    teams: list[TeamRecord] = []
    players: list[PlayerRecord] = []
    spec_by_team_id: dict[str, TeamSpec] = {}
    spec_by_player_id: dict[str, PlayerSpec] = {}

    for ts in team_specs:
        tid = f"{league_id}_{ts.abbr.lower()}"
        spec_by_team_id[tid] = ts
        teams.append(
            TeamRecord(
                team_id=tid,
                league_id=league_id,
                abbreviation=ts.abbr,
                city=ts.city,
                name=ts.name,
                full_name=f"{ts.city} {ts.name}",
                conference=ts.conference,
                division=ts.division,
                venue_name=ts.venue_name,
                venue_city=ts.city,
                altitude_ft=ts.altitude_ft,
                is_dome=ts.is_dome,
                primary_color=ts.primary_color,
                secondary_color=ts.secondary_color,
            )
        )
        for idx, ps in enumerate(roster_map[ts.abbr]):
            pid = f"{league_id}_{ts.abbr.lower()}_{ps.slot}"
            spec_by_player_id[pid] = ps
            parts = ps.full_name.split(" ", 1)
            players.append(
                PlayerRecord(
                    player_id=pid,
                    league_id=league_id,
                    team_id=tid,
                    full_name=ps.full_name,
                    first_name=parts[0],
                    last_name=parts[1] if len(parts) > 1 else parts[0],
                    position=ps.position,
                    jersey_number=ps.jersey,
                    status=ps.status,
                    handedness=ps.handedness,
                    height_in=73 + (idx % 6),
                    weight_lb=195 + (idx * 11),
                    age=23 + (idx % 9),
                    external_ids={"role": ps.role, "slot": ps.slot},
                )
            )
    return teams, players, spec_by_team_id, spec_by_player_id
