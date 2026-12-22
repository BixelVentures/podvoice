"""From a robot vacuum's stored map to a drawable home: rooms with square corners, and the openings between them.

Pure functions on bytes, so the same drawing can be made and tested without Home Assistant.

The source is Roborock's uncompressed V1 map (what python-roborock 7.26.1 keeps in ``MapContent.raw_api_response``):
a header, then blocks of ``u16 kind, u16 header length, u32 payload length``. Block 2 is the picture, one byte for
every 5 x 5 cm, first row lowest (vacuum-map-parser-roborock 0.1.5, map_data_parser.py ``_parse_image`` and
image_parser.py ``parse``): 0 is outside, 1 a wall, 7 a scan, 255 floor without a room; otherwise the high five bits
are the room and the low three say floor (7) or something standing there (0, 1).

How a drawing is made:
1. Straighten: turn the picture until most edges run along the axes.
2. Clean each room: close small gaps, drop what is narrower than the robot itself (rays through windows), fill what
   stands on the floor, and let neighbours meet in the middle of the wall between them.
3. Find the lines the walls follow, across the whole home, so walls in line become one line.
4. Give every field between the lines to the room that covers most of it, and straighten away steps not worth a corner.
5. Openings are the places where the robot saw floor go straight from one room to the next.

Places are centimetres, x to the right and y down like on a drawing, from the middle of the robot's own frame
(25500, 25500 mm: where the dock stood when the map was made), so nothing moves because the picture grew.
"""

from __future__ import annotations

import math
import struct
from collections import Counter
from dataclasses import dataclass
from itertools import pairwise

PIXEL_CM = 5
CENTRE_MM = 25500
_CENTRE = CENTRE_MM // (PIXEL_CM * 10)
_IMAGE_BLOCK = 2
_MAX_PIXELS = 2_000_000
_FLOOR = 7
_NO_ROOM = (0, 7, 0xFF)  # Outside, scan and floor without a room; 1 is a wall without a room.

# All in pixels of 5 cm, or square pixels (400 = 1 m2).
_MARGIN = 12
_ROBOT = 3  # Half of 35 cm: what is narrower is not floor the robot has stood on.
_WALL = 4  # Half of the thickest wall that is drawn as one line (40 cm).
_ROOM_MIN = 160
_FILL_SHARED = 400  # A void between several rooms: a chimney is filled, a stairwell stays.
_FILL_OWN = 2000  # A void inside one room: furniture is filled, a stairwell stays.
_LINE_APART = 5
_LINE_MIN = 8
_CORNER = 40  # A corner must be worth 0.1 m2.
_OPENING_MIN = 10
_NEW_OPENING_CM = 60  # A door that was not there before must be as wide as a door.
_OPENING_REACH = 12
_TURN_MIN = 1.0
_TURN_POINTS = 800
_SAME_WALL = 2  # A wall that moved up to 20 cm is the same wall,
_SAME_FLOOR = (
    320  # and so is a corner of up to 0.8 m2 that came or went (a quarter of a small room).
)

Rows = list[int]  # One integer per row; bit x is pixel x.


@dataclass(frozen=True)
class Scan:
    """A picture of floor: ``left``/``bottom`` in pixels from the middle of the robot's frame, y up."""

    left: int
    bottom: int
    width: int
    height: int
    data: bytes


# ---- Reading -------------------------------------------------------------------------------------


def read_scan(raw: bytes, removed=None) -> Scan:
    """The picture block of a stored map. ``removed`` are pixels the user has erased in the maker's app."""
    if not isinstance(raw, bytes) or len(raw) < 20 or raw[:2] != b"rr":
        raise ValueError("map_format")
    position = struct.unpack_from("<H", raw, 2)[0]
    while position + 8 <= len(raw):
        kind, header, length = struct.unpack_from("<HHI", raw, position)
        start = position + header
        if header < 8 or start + length > len(raw):
            break
        if kind == _IMAGE_BLOCK:
            if header < 24:
                break
            top, left, height, width = struct.unpack_from("<4I", raw, start - 16)
            if width * height != length or not 0 < length <= _MAX_PIXELS:
                break
            data = raw[start : start + length]
            if removed:
                kept = bytearray(data)
                for index in removed:
                    if 0 <= index < length:
                        kept[index] = 0
                data = bytes(kept)
            return Scan(left - _CENTRE, top - _CENTRE, width, height, data)
        position = start + length
    raise ValueError("map_format")


def room_boxes(scan: Scan) -> dict[int, tuple[int, int, int, int]]:
    """Each room's outer pixels, as the maker's parser states them: a check that both read the same picture."""
    boxes = {}
    for segment in _segments(scan):
        rows = _rows(scan, [segment << 3 | _FLOOR])
        used = [y for y, row in enumerate(rows) if row]
        union = _union(rows)
        boxes[segment] = (_low(union), used[0], union.bit_length() - 1, used[-1])
    return boxes


def _segments(scan: Scan) -> list[int]:
    return sorted(
        value >> 3 for value in set(scan.data) if value & 7 == _FLOOR and value not in _NO_ROOM
    )


def _rows(scan: Scan, values) -> Rows:
    table = bytearray(b"0" * 256)
    for value in values:
        table[value] = 49  # "1"
    text = scan.data.translate(bytes(table))[::-1]
    width, height = scan.width, scan.height
    return [int(text[(height - 1 - y) * width : (height - y) * width], 2) for y in range(height)]


# ---- Bits ----------------------------------------------------------------------------------------


def _low(bits: int) -> int:
    return (bits & -bits).bit_length() - 1


def _union(rows: Rows) -> int:
    union = 0
    for row in rows:
        union |= row
    return union


def _bits(bits: int):
    while bits:
        low = bits & -bits
        yield low.bit_length() - 1
        bits ^= low


def _count(rows: Rows) -> int:
    return sum(row.bit_count() for row in rows)


def _join(a: Rows, b: Rows) -> Rows:
    return [x | y for x, y in zip(a, b, strict=True)]


def _both(a: Rows, b: Rows) -> Rows:
    return [x & y for x, y in zip(a, b, strict=True)]


def _without(a: Rows, b: Rows) -> Rows:
    return [x & ~y for x, y in zip(a, b, strict=True)]


def _grown(rows: Rows, steps: int) -> Rows:
    """A square ``steps`` wider on every side. The picture has a margin, so nothing falls off the edge."""
    for _ in range(steps):
        rows = [row | row << 1 | row >> 1 for row in rows]
        rows = [a | b | c for a, b, c in zip([0, *rows[:-1]], rows, [*rows[1:], 0], strict=True)]
    return rows


def _shrunk(rows: Rows, steps: int) -> Rows:
    for _ in range(steps):
        rows = [row & row << 1 & row >> 1 for row in rows]
        rows = [a & b & c for a, b, c in zip([0, *rows[:-1]], rows, [*rows[1:], 0], strict=True)]
    return rows


def _touching(rows: Rows) -> Rows:
    """The pixels beside ``rows`` (not the corners)."""
    padded = [0, *rows, 0]
    return [(padded[y] | padded[y + 2] | row << 1 | row >> 1) & ~row for y, row in enumerate(rows)]


def _runs(bits: int):
    while bits:
        low = bits & -bits
        run = bits & ~(bits + low)
        yield run
        bits ^= run


def _parts(rows: Rows) -> list[Rows]:
    """Connected parts, largest first."""
    owner: list[int] = []

    def root(index):
        while owner[index] != index:
            owner[index] = owner[owner[index]]
            index = owner[index]
        return index

    runs, above = [], []
    for y, row in enumerate(rows):
        here = []
        for run in _runs(row):
            index = len(owner)
            owner.append(index)
            for other, bits in above:
                if bits & run:
                    owner[root(other)] = root(index)
            here.append((index, run))
            runs.append((y, index, run))
        above = here
    parts: dict[int, Rows] = {}
    for y, index, run in runs:
        parts.setdefault(root(index), [0] * len(rows))[y] |= run
    return sorted(parts.values(), key=_count, reverse=True)


# ---- 1. Straighten -------------------------------------------------------------------------------


def place(x_mm: float, y_mm: float, turn: float) -> tuple[int, int]:
    """A point in the robot's frame, as a place on the drawing."""
    x, y = _turned((x_mm - CENTRE_MM) / 10, (y_mm - CENTRE_MM) / 10, -turn)
    return round(x), round(-y)


def _turned(x: float, y: float, degrees: float) -> tuple[float, float]:
    angle = math.radians(degrees)
    cos, sin = math.cos(angle), math.sin(angle)
    return x * cos - y * sin, x * sin + y * cos


def _straightness(points, degrees: float) -> float:
    """How sharply the edges stack up along the two axes when the picture is turned back by ``degrees``."""
    angle = math.radians(degrees)
    cos, sin = math.cos(angle), math.sin(angle)
    # Positions stay within the picture's diagonal on either side of zero; negative ones count from the end.
    reach = 2 * max(max(x for x, _ in points), max(y for _, y in points)) + 4
    total = 0.0
    for a, b in ((cos, sin), (-sin, cos)):
        piles = [0.0] * (2 * reach)
        for x, y in points:
            at = x * a + y * b
            whole = math.floor(at)
            piles[whole + 1] += at - whole
            piles[whole] += 1 - at + whole
        total += sum(pile * pile for pile in piles)
    return total


def _find_turn(scan: Scan, held: float | None) -> float:
    """Degrees the scan stands askew (-45 to 45). A held angle that still fits is kept."""
    union = [0] * scan.height
    for segment in _segments(scan):
        union = _join(union, _rows(scan, _values(segment)))
    edge = _without(union, _shrunk(union, 1))
    points = [(x, y) for y, row in enumerate(edge) for x in _bits(row)]
    points = points[:: max(1, len(points) // _TURN_POINTS)]
    if not points:
        return 0.0

    def best_of(angles):
        return max(angles, key=lambda degrees: _straightness(points, degrees))

    best = best_of([step * 1.5 for step in range(-30, 30)])
    best = best_of([best + step * 0.25 for step in range(-6, 7)])
    score = _straightness(points, best)
    if held is not None and _straightness(points, held) >= 0.85 * score:
        return held
    if abs(best) < _TURN_MIN or _straightness(points, 0) >= 0.95 * score:
        return 0.0
    return best


def _values(segment: int) -> tuple[int, ...]:
    """Every pixel value that belongs to the room: floor and what stands on it."""
    return tuple(segment << 3 | low for low in (0, 1, _FLOOR))


def _straight(scan: Scan, turn: float) -> Scan:
    """The part of the picture that has rooms, turned upright, with a margin."""
    corners = []
    for x0, y0, x1, y1 in room_boxes(scan).values():
        for x, y in ((x0, y0), (x1 + 1, y0), (x0, y1 + 1), (x1 + 1, y1 + 1)):
            corners.append(_turned(x + scan.left, y + scan.bottom, -turn))
    left = math.floor(min(x for x, _ in corners)) - _MARGIN
    bottom = math.floor(min(y for _, y in corners)) - _MARGIN
    width = math.ceil(max(x for x, _ in corners)) + _MARGIN - left
    height = math.ceil(max(y for _, y in corners)) + _MARGIN - bottom
    angle = math.radians(turn)
    cos, sin = math.cos(angle), math.sin(angle)
    source, wide, high = scan.data, scan.width, scan.height
    data = bytearray(width * height)
    for row in range(height):
        y = bottom + row + 0.5
        from_x = -y * sin - scan.left + (left + 0.5) * cos
        from_y = y * cos - scan.bottom + (left + 0.5) * sin
        base = row * width
        for column in range(width):
            x_at, y_at = math.floor(from_x + column * cos), math.floor(from_y + column * sin)
            if 0 <= x_at < wide and 0 <= y_at < high:
                data[base + column] = source[y_at * wide + x_at]
    return Scan(left, bottom, width, height, bytes(data))


# ---- 2. Clean each room --------------------------------------------------------------------------


def _clean(scan: Scan) -> dict[int, Rows]:
    floors = {segment: _rows(scan, [segment << 3 | _FLOOR]) for segment in _segments(scan)}
    floors = {segment: rows for segment, rows in floors.items() if _count(rows) >= _ROOM_MIN}
    all_floor = [0] * scan.height
    for rows in floors.values():
        all_floor = _join(all_floor, rows)
    taken, result = [0] * scan.height, {}
    for segment, floor in floors.items():
        body = _rows(scan, _values(segment))
        body = _join(body, _shrunk(_grown(body, 2), 2))
        body = _without(body, _without(all_floor, floor))
        solid = _grown(_shrunk(_filled(body), _ROBOT), _ROBOT)
        solid = _without(_without(solid, _without(all_floor, floor)), taken)
        parts = _parts(solid)
        if parts and _count(parts[0]) >= _ROOM_MIN:
            result[segment] = parts[0]
            taken = _join(taken, parts[0])
    _meet(result, scan.height)
    _fill_voids(result, scan)
    return result


def _filled(rows: Rows) -> Rows:
    """Close the holes too small to be anything but furniture; the larger are judged with all rooms in place."""
    full = (1 << max(row.bit_length() for row in rows) + 1) - 1 if any(rows) else 0
    for part in _parts([full & ~row for row in rows])[1:]:
        if _count(part) <= _FILL_SHARED:
            rows = _join(rows, part)
    return rows


def _meet(rooms: dict[int, Rows], height: int) -> None:
    """Neighbours grow towards each other until the wall between them is a line; outer walls stay."""
    union = [0] * height
    for rows in rooms.values():
        union = _join(union, rows)
    gap = _without(_shrunk(_grown(union, _WALL), _WALL), union)
    for _ in range(_WALL * 2):
        if not any(gap):
            return
        grown = {segment: _both(_touching(rows), gap) for segment, rows in rooms.items()}
        for segment, rows in grown.items():
            rows = _both(rows, gap)
            rooms[segment] = _join(rooms[segment], rows)
            gap = _without(gap, rows)


def _fill_voids(rooms: dict[int, Rows], scan: Scan) -> None:
    union = [0] * scan.height
    for rows in rooms.values():
        union = _join(union, rows)
    full = (1 << scan.width) - 1
    for void in _parts([full & ~row for row in union]):
        if void[0]:  # The outside: the picture's margin is part of it.
            continue
        edge = _touching(void)
        contact = {segment: _count(_both(edge, rows)) for segment, rows in rooms.items()}
        around = [segment for segment, count in contact.items() if count]
        if _count(void) <= (_FILL_OWN if len(around) == 1 else _FILL_SHARED):
            segment = max(around, key=lambda item: contact[item])
            rooms[segment] = _join(rooms[segment], void)


# ---- 3. The lines the walls follow ---------------------------------------------------------------


def _lines(weights: Counter, needed) -> list[int]:
    """The strongest edges first, none closer than 25 cm; every room keeps its own outer edges."""

    def pile(at):
        return sum(weights[near] for near in range(at - 2, at + 3))

    lines: list[int] = []

    def add(at):
        weight = pile(at)
        middle = (
            sum(weights[near] * near for near in range(at - 2, at + 3)) / weight if weight else at
        )
        middle = round(middle)
        if all(abs(middle - line) >= _LINE_APART for line in lines):
            lines.append(middle)

    for at in sorted(weights, key=lambda item: (-pile(item), item)):
        if pile(at) < _LINE_MIN:
            break
        if all(abs(at - line) >= _LINE_APART for line in lines):
            add(at)
    for at in needed:
        if all(abs(at - line) >= _LINE_APART for line in lines):
            lines.append(at)
    return sorted(lines)


def _wall_lines(rooms: dict[int, Rows]) -> tuple[list[int], list[int]]:
    across, up = Counter(), Counter()
    need_x, need_y = [], []
    for rows in rooms.values():
        for y, (below, row) in enumerate(pairwise([0, *rows, 0])):
            up[y] += (below ^ row).bit_count()
            for x in _bits(row ^ row << 1):
                across[x] += 1
        union, used = _union(rows), [y for y, row in enumerate(rows) if row]
        need_x += [_low(union), union.bit_length()]
        need_y += [used[0], used[-1] + 1]
    return _lines(across, need_x), _lines(up, need_y)


# ---- 4. The fields between the lines -------------------------------------------------------------


class _Fields:
    """Who owns each field between the lines. Index 0 and -1 are outside in both directions."""

    def __init__(self, rooms: dict[int, Rows], xs: list[int], ys: list[int]) -> None:
        self.xs, self.ys = xs, ys
        self.wide, self.high = len(xs) + 1, len(ys) + 1
        self.size = [[0] * self.wide for _ in range(self.high)]
        self.held: list[list[dict]] = [[{} for _ in range(self.wide)] for _ in range(self.high)]
        self.owner = [[0] * self.wide for _ in range(self.high)]
        for j, (y0, y1) in enumerate(pairwise(ys), 1):
            for i, (x0, x1) in enumerate(pairwise(xs), 1):
                size, mask, held = (x1 - x0) * (y1 - y0), (1 << x1 - x0) - 1, {}
                for segment, rows in rooms.items():
                    count = sum((row >> x0 & mask).bit_count() for row in rows[y0:y1])
                    if count:
                        held[segment] = count
                self.size[j][i], self.held[j][i] = size, held
                held[0] = size - sum(held.values())
                self.owner[j][i] = max(held, key=lambda item: (held[item], item))
        self.total = {segment: _count(rows) for segment, rows in rooms.items()}
        for _ in range(3):
            self._one_piece()
            if not self._straighten():
                break
        self._one_piece()

    def _corners(self, j: int, i: int) -> int:
        """Polygon corners where the four fields around a crossing meet."""
        a, b = self.owner[j][i], self.owner[j][i + 1]
        c, d = self.owner[j + 1][i], self.owner[j + 1][i + 1]
        total = 0
        for segment in {a, b, c, d} - {0}:
            mine = (a == segment, b == segment, c == segment, d == segment)
            count = sum(mine)
            if count in (1, 3):
                total += 1
            elif count == 2 and mine[0] == mine[3]:
                total += 2
        return total

    def _try(self, fields, segment: int) -> bool:
        """Give the fields to ``segment`` if the simpler outline is worth the floor it misstates."""
        old = self.owner[fields[0][0]][fields[0][1]]
        lost = sum(self.held[j][i].get(old, 0) for j, i in fields)
        gained = sum(self.held[j][i].get(segment, 0) for j, i in fields)
        if old and self._kept(old) - lost < self.total[old] / 2:
            return False
        crossings = {
            (j + dj, i + di)
            for j, i in fields
            for dj in (-1, 0)
            for di in (-1, 0)
            if 0 <= j + dj < self.high - 1 and 0 <= i + di < self.wide - 1
        }
        before = sum(self._corners(*at) for at in crossings)
        for j, i in fields:
            self.owner[j][i] = segment
        after = sum(self._corners(*at) for at in crossings)
        if (before - after) * _CORNER > lost - gained:
            return True
        for j, i in fields:
            self.owner[j][i] = old
        return False

    def _kept(self, segment: int) -> int:
        return sum(
            self.held[j][i].get(segment, 0)
            for j in range(1, self.high - 1)
            for i in range(1, self.wide - 1)
            if self.owner[j][i] == segment
        )

    def _steps(self):
        """Every row or column of fields with one owner on one side of a border and one on the other."""
        inner_j, inner_i = range(1, self.high - 1), range(1, self.wide - 1)
        for outer, inner, turned in ((inner_j, inner_i, False), (inner_i, inner_j, True)):
            for at in outer:
                for side in (-1, 1):
                    run, pair = [], None
                    for along in inner:
                        here = (along, at) if turned else (at, along)
                        there = (along, at + side) if turned else (at + side, along)
                        now = (self.owner[here[0]][here[1]], self.owner[there[0]][there[1]])
                        if now != pair:
                            if run and pair[0] != pair[1]:
                                yield run, pair[1]
                            run, pair = [], now
                        run.append(here)
                    if run and pair[0] != pair[1]:
                        yield run, pair[1]

    def _straighten(self) -> bool:
        changed = False
        for _ in range(12):
            moved = False
            for fields, segment in list(self._steps()):
                old = self.owner[fields[0][0]][fields[0][1]]
                if old != segment and all(self.owner[j][i] == old for j, i in fields):
                    moved |= self._try(fields, segment)
            changed |= moved
            if not moved:
                break
        return changed

    def _one_piece(self) -> None:
        """A room is one piece; a small field nobody owns inside the home goes to a neighbour."""
        seen, pieces = set(), {}
        for j in range(self.high):
            for i in range(self.wide):
                if (j, i) in seen:
                    continue
                segment, piece, queue = self.owner[j][i], [], [(j, i)]
                seen.add((j, i))
                while queue:
                    a, b = queue.pop()
                    piece.append((a, b))
                    for at in ((a - 1, b), (a + 1, b), (a, b - 1), (a, b + 1)):
                        inside = 0 <= at[0] < self.high and 0 <= at[1] < self.wide
                        if inside and at not in seen and self.owner[at[0]][at[1]] == segment:
                            seen.add(at)
                            queue.append(at)
                pieces.setdefault(segment, []).append(piece)
        for segment, found in pieces.items():
            found.sort(key=lambda piece: sum(self.size[j][i] for j, i in piece), reverse=True)
            if not segment:
                found = [
                    piece
                    for piece in found
                    if (0, 0) not in piece
                    and sum(self.size[j][i] for j, i in piece) <= _FILL_SHARED
                ]
            for piece in found if not segment else found[1:]:
                self._give_away(piece)

    def _give_away(self, piece) -> None:
        mine, borders = self.owner[piece[0][0]][piece[0][1]], Counter()
        for j, i in piece:
            for a, b in ((j - 1, i), (j + 1, i), (j, i - 1), (j, i + 1)):
                if self.owner[a][b] != mine:
                    borders[self.owner[a][b]] += 1
        if borders:
            segment = max(borders, key=lambda item: (borders[item], item))
            for j, i in piece:
                self.owner[j][i] = segment

    def outlines(self, segment: int) -> list[list[tuple[int, int]]]:
        """Closed outlines in line numbers, the room on the left: the outer one first, then holes."""
        ahead: dict[tuple, list[tuple]] = {}
        for j in range(1, self.high - 1):
            for i in range(1, self.wide - 1):
                if self.owner[j][i] != segment:
                    continue
                # Field (j, i) lies between lines j-1..j and i-1..i.
                x0, x1, y0, y1 = i - 1, i, j - 1, j
                for (dj, di), a, b in (
                    ((-1, 0), (x0, y0), (x1, y0)),
                    ((0, 1), (x1, y0), (x1, y1)),
                    ((1, 0), (x1, y1), (x0, y1)),
                    ((0, -1), (x0, y1), (x0, y0)),
                ):
                    if self.owner[j + dj][i + di] != segment:
                        ahead.setdefault(a, []).append(b)
        loops = []
        while ahead:
            start = min(ahead)
            loop, came, at = [], None, start
            while True:
                choices = ahead[at]
                heading = (at[0] - came[0], at[1] - came[1]) if came else None
                # Where two fields only share a corner, stay with the field we follow (turn left).
                left = heading and (at[0] - heading[1], at[1] + heading[0])
                following = left if left in choices else choices[0]
                choices.remove(following)
                if not choices:
                    del ahead[at]
                if heading != (following[0] - at[0], following[1] - at[1]):
                    loop.append(at)
                came, at = at, following
                if at == start:
                    break
            if (at[0] - came[0], at[1] - came[1]) == (
                loop[1][0] - loop[0][0],
                loop[1][1] - loop[0][1],
            ):
                loop.pop(0)
            loops.append([(self.xs[x], self.ys[y]) for x, y in loop])
        loops = [_corners_only(loop) for loop in loops]
        return sorted(loops, key=lambda loop: abs(_signed(loop)), reverse=True)

    def borders(self) -> dict[tuple[int, int], list[tuple]]:
        """Pair of rooms -> the straight pieces of border they share: (upright, line, from, to)."""
        found: dict[tuple[int, int], list[tuple]] = {}
        for upright in (True, False):
            outer, inner = (self.wide, self.high) if upright else (self.high, self.wide)
            lines, along = (self.xs, self.ys) if upright else (self.ys, self.xs)
            for at in range(1, outer - 2):
                run, pair = None, None
                for step in range(1, inner):
                    if upright:
                        now = (self.owner[step][at], self.owner[step][at + 1])
                    else:
                        now = (self.owner[at][step], self.owner[at + 1][step])
                    now = tuple(sorted(now)) if now[0] and now[1] and now[0] != now[1] else None
                    if now != pair:
                        if pair:
                            piece = (upright, lines[at], along[run - 1], along[step - 1])
                            found.setdefault(pair, []).append(piece)
                        run, pair = step, now
        return found


def _corners_only(loop):
    return [
        here
        for before, here, after in zip(
            [loop[-1], *loop[:-1]], loop, [*loop[1:], loop[0]], strict=True
        )
        if not (before[0] == here[0] == after[0] or before[1] == here[1] == after[1])
    ]


def _signed(loop) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in pairwise([*loop, loop[0]])) / 2


# ---- 5. Openings ---------------------------------------------------------------------------------


def _contacts(a: Rows, b: Rows, blocked: Rows):
    """Where floor goes from one room to the other, straight or over one unknown pixel: (upright, line, along)."""
    for one, two in ((a, b), (b, a)):
        for y, row in enumerate(one):
            for x in _bits((row << 1 | (row << 1 & ~two[y] & ~blocked[y]) << 1) & two[y]):
                yield True, x, y
            if y + 1 < len(one):
                direct = row & two[y + 1]
                over = row & ~two[y + 1] & ~blocked[y + 1] & two[y + 2] if y + 2 < len(one) else 0
                for x in _bits(direct | over):
                    yield False, y + 1, x


def _openings(scan: Scan, fields: _Fields) -> list[tuple[tuple[int, int], tuple]]:
    blocked = _rows(scan, [value for value in range(256) if value & 7 in (0, 1) and value])
    result = []
    for pair, borders in sorted(fields.borders().items()):
        floor = [_rows(scan, [segment << 3 | _FLOOR]) for segment in pair]
        seen: dict[tuple, set[int]] = {}
        for upright, line, along in _contacts(*floor, blocked):
            x, y = (line, along) if upright else (along, line)
            near = []
            for border in borders:
                across, step = (x, y) if border[0] else (y, x)
                past = max(border[2] - step, step - border[3] + 1, 0)
                near.append((abs(across - border[1]) + past, border, step))
            distance, border, step = min(near)
            if distance <= _OPENING_REACH:
                seen.setdefault(border, set()).add(min(max(step, border[2]), border[3] - 1))
        for border, steps in sorted(seen.items()):
            for low, high in _stretches(steps):
                if high - low >= _OPENING_MIN:
                    low = border[2] if low - border[2] <= 3 else low
                    high = border[3] if border[3] - high <= 3 else high
                    result.append((pair, (border[0], border[1], low, high)))
    return result


def _stretches(steps):
    """Whole numbers with gaps of at most 15 cm, as (first, one past the last)."""
    ordered = sorted(steps)
    start = before = ordered[0]
    for step in ordered[1:]:
        if step - before > 4:
            yield start, before + 1
            start = step
        before = step
    yield start, before + 1


# ---- The drawing ---------------------------------------------------------------------------------


def draw(scan: Scan, held: dict | None = None) -> dict:
    """The home as rooms and openings, in cm. ``held`` is returned as it is while it still describes the scan:
    furniture that moved a chair's width, or a door closed during the scan, does not move a wall."""
    if not _segments(scan):
        return {"turn": 0.0, "rooms": [], "openings": []}
    turn = _find_turn(scan, held["turn"] if held else None)
    upright = _straight(scan, turn)
    rooms = _clean(upright)
    if not rooms:
        return {"turn": 0.0, "rooms": [], "openings": []}
    fields = _Fields(rooms, *_wall_lines(rooms))

    def point(x: int, y: int) -> list[int]:
        return [(upright.left + x) * PIXEL_CM, -(upright.bottom + y) * PIXEL_CM]

    drawn = []
    for segment in sorted(rooms):
        outlines = [_from_the_top([point(*at) for at in loop]) for loop in fields.outlines(segment)]
        if outlines:
            holes = {"holes": outlines[1:]} if len(outlines) > 1 else {}
            drawn.append({"segment": segment, "polygon": outlines[0], **holes})
    openings = []
    for pair, (standing, line, low, high) in _openings(upright, fields):
        ends = ((line, low), (line, high)) if standing else ((low, line), (high, line))
        openings.append({"rooms": list(pair), "line": sorted(point(*end) for end in ends)})
    fresh = {"turn": turn, "rooms": drawn, "openings": openings}
    return held if held and still_fits(held, fresh) else fresh


def _from_the_top(loop):
    first = min(range(len(loop)), key=lambda index: (loop[index][1], loop[index][0]))
    return loop[first:] + loop[:first]


def _covers(before: dict, after: dict) -> tuple[Rows, Rows]:
    """The floor each of two drawn rooms covers, on one grid of 5 cm with a margin."""
    loops = [[room["polygon"], *room.get("holes", ())] for room in (before, after)]
    points = [point for room in loops for loop in room for point in loop]
    left, top = (min(point[axis] for point in points) // PIXEL_CM - 1 for axis in (0, 1))
    high = max(point[1] for point in points) // PIXEL_CM - top + 1
    wide = max(point[0] for point in points) // PIXEL_CM - left + 1
    covers = []
    for room in loops:
        rows = [0] * high
        for loop in room:
            for (x0, y0), (x1, y1) in pairwise([*loop, loop[0]]):
                if x0 == x1:  # Everything right of an upright edge changes sides.
                    right = (1 << wide) - (1 << x0 // PIXEL_CM - left)
                    for y in range(min(y0, y1) // PIXEL_CM - top, max(y0, y1) // PIXEL_CM - top):
                        rows[y] ^= right
        covers.append(rows)
    return covers[0], covers[1]


def still_fits(held: dict, fresh: dict) -> bool:
    if held["turn"] != fresh["turn"]:
        return False
    before = {room["segment"]: room for room in held["rooms"]}
    after = {room["segment"]: room for room in fresh["rooms"]}
    if set(before) != set(after):
        return False
    for segment, room in after.items():
        old, new = _covers(before[segment], room)
        moved = _both(_join(old, new), [~(a & b) for a, b in zip(old, new, strict=True)])
        moved = _grown(_shrunk(moved, _SAME_WALL), _SAME_WALL)
        if _count(moved) > min(_SAME_FLOOR, _count(old) / 4):
            return False
    return all(
        _length(item) < _NEW_OPENING_CM or any(_same_opening(item, old) for old in held["openings"])
        for item in fresh["openings"]
    )


def _length(opening: dict) -> int:
    (x0, y0), (x1, y1) = opening["line"]
    return abs(x1 - x0) + abs(y1 - y0)


def _same_opening(new: dict, old: dict) -> bool:
    """The same pair of rooms, mostly the same place, and not much wider (a wall that came down)."""
    if new["rooms"] != old["rooms"]:
        return False
    for axis in (0, 1):
        a, b = (sorted(point[axis] for point in item["line"]) for item in (new, old))
        if a[0] != a[1]:
            shared = min(a[1], b[1]) - max(a[0], b[0])
            return shared >= (a[1] - a[0]) / 2 and a[1] - a[0] <= b[1] - b[0] + 60
    return False
