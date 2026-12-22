"""Draws a home the way a Roborock stores it: the uncompressed V1 map, 5 cm to a pixel.

A home is rooms (rectangles in cm, y down as on a drawing), doors cut through the gaps between them and furniture.
The scan can be skewed, frayed along the walls, speckled with chair legs and pierced by rays through windows,
like a real one. Block and pixel layout: vacuum-map-parser-roborock 0.1.5, map_data_parser.py and image_parser.py.
"""

import math
import random
import struct
from dataclasses import dataclass, field

PIXEL = 5
CENTRE = 510  # The dock's first place: 25500 mm in the robot's own frame.
HALF = 160  # Pixels from the centre to each side of the stored picture.
FLOOR, OBSTACLE, WALL = 7, 0, 1


@dataclass
class Home:
    """``rooms``: segment -> rectangles; ``doors``: (segment, rectangle); ``furniture``: rectangles."""

    rooms: dict
    doors: list = field(default_factory=list)
    furniture: list = field(default_factory=list)
    skew: float = 0.0
    fray: int = 0  # Centimetres the scan may be off along a wall.
    specks: int = 0
    rays: list = field(default_factory=list)  # (segment, x, y, degrees, length cm)
    seed: int = 1


def _inside(rect, x, y):
    return rect[0] <= x < rect[2] and rect[1] <= y < rect[3]


def _room(home, x, y):
    for segment, rects in home.rooms.items():
        if any(_inside(rect, x, y) for rect in rects):
            return segment
    return next((segment for segment, rect in home.doors if _inside(rect, x, y)), None)


def pixels(home):
    """The stored picture: HALF*2 square, first row lowest (the robot's y points up)."""
    key = repr(home)
    if key not in _DRAWN:
        _DRAWN[key] = _pixels(home)
    return _DRAWN[key]


_DRAWN = {}


def _pixels(home):
    size, chance = HALF * 2, random.Random(home.seed)
    turn = math.radians(home.skew)
    cos, sin = math.cos(turn), math.sin(turn)
    # The fray is a slow wave plus a pixel of noise, so an edge wanders instead of flickering.
    phase = [chance.uniform(0, math.tau) for _ in range(4)]
    grid = bytearray(size * size)
    sides = list(zip(*(rect for rects in home.rooms.values() for rect in rects), strict=True))
    around = (min(sides[0]) - 30, min(sides[1]) - 30, max(sides[2]) + 30, max(sides[3]) + 30)
    for row in range(size):
        for column in range(size):
            px, py = (column - HALF + 0.5) * PIXEL, (row - HALF + 0.5) * PIXEL
            x, y = px * cos + py * sin, -(-px * sin + py * cos)
            if not _inside(around, x, y):
                continue
            if home.fray:
                x += home.fray * 0.6 * math.sin(y / 37 + phase[0]) + chance.uniform(-1, 1) * 2
                y += home.fray * 0.6 * math.sin(x / 41 + phase[1]) + chance.uniform(-1, 1) * 2
            segment = _room(home, x, y)
            if segment is None:
                near = next(
                    (s for a in (-7, 0, 7) for b in (-7, 0, 7) if (s := _room(home, x + a, y + b))),
                    None,
                )
                grid[row * size + column] = near << 3 | WALL if near else 0
            elif any(_inside(rect, x, y) for rect in home.furniture):
                edge = any(
                    not any(_inside(rect, x + a, y + b) for rect in home.furniture)
                    for a, b in ((-6, 0), (6, 0), (0, -6), (0, 6))
                )
                grid[row * size + column] = segment << 3 | OBSTACLE if edge else 0
            else:
                grid[row * size + column] = segment << 3 | FLOOR
    floor = [index for index, value in enumerate(grid) if value & 7 == FLOOR]
    for index in chance.sample(floor, min(home.specks, len(floor))):
        grid[index] = grid[index] & 0xF8 | OBSTACLE
    for segment, x, y, degrees, length in home.rays:
        for step in range(0, length, 2):
            wide = 2 if step < length / 2 else 1
            rx, ry = (
                x + step * math.cos(math.radians(degrees)),
                y + step * math.sin(math.radians(degrees)),
            )
            for off in range(-wide, wide + 1):
                column = HALF + math.floor(rx / PIXEL)
                row = HALF + math.floor(-ry / PIXEL) + off
                if grid[row * size + column] & 7 != FLOOR:
                    grid[row * size + column] = segment << 3 | FLOOR
    return bytes(grid)


def _block(kind, payload, extra=b""):
    return struct.pack("<HHI", kind, 8 + len(extra), len(payload)) + extra + payload


def millimetres(x, y, skew=0.0):
    """A place on the drawing (cm) as the robot reports it."""
    turn = math.radians(skew)
    up = -y
    return (
        round(25500 + 10 * (x * math.cos(turn) - up * math.sin(turn))),
        round(25500 + 10 * (x * math.sin(turn) + up * math.cos(turn))),
    )


def raw_map(home, *, dock=(0, 0), robot=(0, 0), index=4, sequence=9, picture=None):
    """The bytes Home Assistant keeps in ``MapContent.raw_api_response``."""
    size = HALF * 2
    data = pixels(home) if picture is None else picture
    corner = CENTRE - HALF
    image = _block(2, data, struct.pack("<I4I", 0, corner, corner, size, size))
    blocks = [image]
    if dock is not None:
        blocks.append(_block(1, struct.pack("<iii", *millimetres(*dock, home.skew), 0)))
    if robot is not None:
        blocks.append(_block(8, struct.pack("<iii", *millimetres(*robot, home.skew), 0)))
    blocks.append(_block(1024, b"\x00" * 20))
    body = b"".join(blocks)
    return struct.pack("<2sHIHHII", b"rr", 20, len(body), 1, 1, index, sequence) + body


# ---- Homes the tests share -----------------------------------------------------------------------

KITCHEN, LIVING, HALL, TOILET, BEDROOM = 16, 17, 18, 19, 20


def ground_floor(**scan):
    """Kitchen and living room side by side with a door, a hall below both and a 95 x 140 cm toilet in it."""
    return Home(
        rooms={
            KITCHEN: [(-500, -400, -110, 0)],
            LIVING: [(-100, -400, 420, 0)],
            HALL: [(-500, 10, 310, 150)],
            TOILET: [(320, 10, 420, 150)],
        },
        doors=[
            (KITCHEN, (-110, -250, -100, -170)),
            (LIVING, (100, 0, 190, 10)),
            (HALL, (-300, 0, -220, 10)),
            (HALL, (310, 50, 320, 120)),
        ],
        furniture=[
            (-380, -260, -240, -170),  # A kitchen island.
            (120, -260, 210, -150),  # A coffee table.
            (400, -330, 420, -200),  # A low shelf along the wall.
        ],
        **scan,
    )


def open_plan(**scan):
    """An L-shaped living room and a kitchen that meet without a wall."""
    return Home(
        rooms={
            LIVING: [(-400, -300, 100, 0), (-400, 0, -100, 250)],
            KITCHEN: [(100, -300, 450, 0)],
        },
        furniture=[(-250, -200, -120, -120)],
        **scan,
    )


def upstairs(**scan):
    return Home(
        rooms={BEDROOM: [(-200, -300, 200, 100)], HALL: [(-200, 110, 200, 260)]},
        doors=[(HALL, (-40, 100, 45, 110))],
        **scan,
    )
