/**
 * The shape of the note highway Encore draws while nothing is playing.
 *
 * Not a renderer. `<chart-preview-player>` is the renderer, and the moment a preview opens it
 * takes the box over; this is the still lane underneath it, so that a rail with a chart in it and
 * no preview running shows an instrument waiting rather than a hole.
 *
 * The lane is the package's lane, projected the way the package's camera projects it, so pressing
 * Play swaps one picture for the same picture. `preview/lane-skin.ts` already paints Encore's art
 * into the textures the package renders; what this adds is the other half of that, which is the
 * frame the art is seen in. Everything below is read out of chart-preview 1.3.0's own source
 * (`dist/index.mjs`, and `src/ChartPreview.ts` beside it): the camera, the highway plane and the
 * strike line sprite are all things the package places and tells nobody about, so the numbers are
 * copied and the arithmetic is Encore's.
 *
 * Geometry in a fixed viewBox, plus the one set of colours that is not Encore's. A pure function
 * of the lane it is asked to draw is a thing a node test can check to the pixel, and the box's
 * own aspect ratio stays out of it: see `HIGHWAY_WIDTH` for how. Every other colour belongs to
 * the component.
 */

/**
 * The user-unit box the geometry is drawn in, and what its two numbers mean.
 *
 * The height is the drawn box's height. `preserveAspectRatio="xMidYMid slice"` on the `<svg>`
 * scales this box until it covers the drawn one and centres it, so while the drawn box is no
 * wider than this one, the scale is set by the height alone and the width is simply cropped.
 * That is what lets every number below be a constant: the package's camera has a 90 degree
 * VERTICAL field of view and takes its aspect from the container, so a world length covers the
 * same fraction of the box's height whatever the box's aspect is, and only the crop changes.
 *
 * The width is therefore not the box's width but the widest box this drawing covers, 4:1. A box
 * wider than that would be covered by scaling to its width instead, and the whole lane would sit
 * too low. Every box that draws this is far narrower: the frames are 16:9 and the drawing is laid
 * out in a box of the frame's width and more than twice its height (see `highwayCrop` below), so
 * it is under 1:1. `Highway.svelte.test.ts` holds the frames to their aspect.
 */
export const HIGHWAY_HEIGHT = 180
export const HIGHWAY_WIDTH = 720

/**
 * Five lanes, which is the lane the still drawing shows until it is told which track it stands
 * in for, and the lane the frame's crop is worked out against.
 *
 * It used to be five always, whatever the selects above the lane said, on the reasoning that a
 * picture which changes shape while nothing is playing is worse than one that is wrong about
 * the instrument. That was affordable while the lane was a third of the frame. Now that it
 * fills it, a drum chart's still lane being five lanes and 79% of the frame wide is a lane that
 * loses a fifth of its width and changes all its colours the moment Play is pressed, which is
 * the one thing this drawing exists to prevent. So the surfaces that know the track hand the
 * drawing its instrument type (see `Highway.svelte`), and five is what is left for the moment
 * before anything is known. Five is also the right five for most of what plays: guitar, bass,
 * rhythm and keys all load as a five-fret lane.
 */
export const HIGHWAY_FRETS = 5

/**
 * Clone Hero's five frets, in the order `chart-preview` names its five-fret lanes: green, red,
 * yellow, blue, orange.
 *
 * Values rather than custom properties, and here rather than in tokens.css, because they name the
 * buttons on a controller and not anything in Encore's palette. The red in particular is the
 * guitar's second fret and not --danger: drawn from that token it would be the app's error colour
 * saying something it does not mean, and it would move the day the error colour is retuned.
 * tokens.css is the one source for the scale, and the way to keep that true is to declare a colour
 * that is not in the scale as what it is instead of inventing a token for it.
 *
 * Here rather than in the component because the still lane is no longer the only thing that paints
 * them: `preview/lane-skin.ts` draws the same five onto the strike line the playing preview
 * renders, and two lists would be two sets of frets the first time one of them was retuned.
 */
export const HIGHWAY_FRET_COLOURS = ['#4ade80', '#f87171', '#facc15', '#60a5fa', '#fb923c']

/**
 * The class of a surface that is dark in every theme, of which the highway is the first.
 *
 * tokens.css declares Violet's palette on this class as well as on the root, so everything
 * inside it reads Violet's values whatever the window is drawn in. The still lane carries it in
 * its markup; `preview/lane-skin.ts` resolves the playing lane's four colours on an element of
 * it, which is why the name is a constant here and not only a word in two stylesheets. Home's
 * hero is the other such surface and carries the class the same way.
 */
export const FIXED_DARK = 'fixed-dark'

/**
 * The marks on the lane, as fractions of one lane's width.
 *
 * Shared with `preview/lane-skin.ts`, which draws these same marks into the textures the playing
 * preview renders. One number each rather than one here and one there: a rail retuned on one side
 * of the swap and not the other is a rail that jumps when a user presses Play, which is the whole
 * defect this module exists to keep out.
 */
/** A rail or a beat line. A hairline: a lane is about 56 of these across. */
export const HIGHWAY_LINE_W = 1 / 55.65
/** The strike line itself, and the outline of a fret ring. */
export const HIGHWAY_STRIKE_W = 2.2 / 55.65
/** Half a fret ring, which is about as wide as the note that lands in it. */
export const HIGHWAY_FRET_RX = 0.44
/** How flat a ring is: a circle lying on the highway, seen from 60 degrees above it. */
export const HIGHWAY_FRET_FLATTEN = 0.5
/** The light over the strike line, which is where a player is looking. */
export const HIGHWAY_GLOW_R = 3.4
export const HIGHWAY_GLOW_ALPHA = 0.16

/**
 * How many beat lines one tile of the highway texture carries.
 *
 * The texture repeats twice over the plane, so this many times two is what the lane shows. They
 * are decoration and not beats, and while a preview plays the renderer scrolls them; this module
 * draws them where the tile sits at offset zero, which is where the texture starts.
 */
export const HIGHWAY_BEATS_PER_TILE = 2

/**
 * The lane to draw, in the world units the package's scene is built in.
 *
 * `laneLayout` in `preview/lane-skin.ts` is what produces one, from the package's own lane
 * arithmetic. Declared here and imported there rather than the other way round, so that this
 * module depends on nothing.
 */
export interface HighwayLane {
  /** How wide the highway plane is. The lane sits on it with an apron either side. */
  planeWidth: number
  /** Lane centres in world x, left to right. Evenly spaced, which is where the pitch comes from. */
  centres: number[]
  /** The strike line sprite's height in world units, which the renderer fixes by instrument type. */
  strikeHeight: number
  /** The fret colours for those lanes, left to right. */
  frets: string[]
}

/**
 * chart-preview 1.3.0's camera: `ChartCamera`, a `THREE.PerspectiveCamera`.
 *
 * 90 degrees of vertical field of view at (0, -1.3, 0.8), pitched 60 degrees so it looks down and
 * along the highway. `aspect` is the container's, and it scales x alone: tan(45 degrees) is 1, so
 * a point's height on screen is its height in camera space over its depth, and its offset across
 * the screen is that same ratio divided by the aspect. Measured in the box's HEIGHT, then, both
 * axes are the same simple ratio and the aspect drops out. That is the projection this module
 * implements, and the reason it can hold still while the box changes shape.
 */
const CAMERA_Y = -1.3
const CAMERA_Z = 0.8
const CAMERA_PITCH = Math.PI / 3
const SIN_PITCH = Math.sin(CAMERA_PITCH)
const COS_PITCH = Math.cos(CAMERA_PITCH)

/**
 * The highway plane: `PlaneGeometry(planeWidth, 2)` at y = -0.1, on z = 0, from
 * `addHighwayToScene`.
 *
 * Finite, which is the thing a flat drawing of a lane gets wrong. Its far edge is a horizon
 * partway down the box with nothing above it but the colour the renderer clears to, and its near
 * edge is below the bottom of the box, so the lane runs off the bottom rather than stopping.
 */
const PLANE_NEAR_Y = -1.1
const PLANE_FAR_Y = 0.9

/**
 * How many times the highway texture repeats over the plane, from the `repeat` the package sets
 * on it. One tile is therefore half the plane deep, and the plane shows two of them.
 */
const TEXTURE_REPEAT = 2

/** Where `addStrikelineToScene` puts the strike line sprite. */
const STRIKE_Y = -1

/**
 * Where the package stops drawing a note: `NotesManager`'s two clipping planes.
 *
 * A note is on the lane from the plane's far edge to the strike line and nowhere else, so these
 * two numbers are the whole of what "the notes" can cover, and they are what `highwayReach` asks
 * the frame about.
 */
const NOTES_NEAR_Y = -1
const NOTES_FAR_Y = 0.9

/** How far in front of the camera a point at `y` on the highway plane is. */
export function highwayDepth(y: number): number {
  return SIN_PITCH * (y - CAMERA_Y) + COS_PITCH * CAMERA_Z
}

/**
 * User units per world unit at that depth, across the lane and down the box alike.
 *
 * One number for both axes because the sprite the strike line is drawn on is a billboard: it
 * faces the camera, so what is drawn in it is scaled and never foreshortened.
 */
export function highwayScale(y: number): number {
  return HIGHWAY_HEIGHT / (2 * highwayDepth(y))
}

export interface HighwayPoint {
  x: number
  y: number
}

/** Where a point on the highway plane lands in the box. */
export function highwayProject(x: number, y: number): HighwayPoint {
  const scale = highwayScale(y)
  // How far above the camera's own axis the point is, which is what the vertical divides.
  const up = COS_PITCH * (y - CAMERA_Y) - SIN_PITCH * CAMERA_Z
  return { x: HIGHWAY_WIDTH / 2 + x * scale, y: HIGHWAY_HEIGHT / 2 - up * scale }
}

/**
 * A rectangle of highway, projected: an SVG `points` list, far edge first.
 *
 * Everything drawn on the plane is one of these, including the rails and the beat lines, which
 * are rectangles the width of a line rather than strokes. A stroke is one width along its whole
 * length and a rail is not: it is a mark on a surface running away from the viewer, so it narrows
 * with everything else. Drawn as a stroke it would be several times too heavy at the horizon.
 */
export function highwayQuad(x0: number, x1: number, y0: number, y1: number): string {
  const corners = [
    highwayProject(x0, y1),
    highwayProject(x1, y1),
    highwayProject(x1, y0),
    highwayProject(x0, y0)
  ]
  return corners.map((p) => `${p.x},${p.y}`).join(' ')
}

export interface HighwayEllipse {
  cx: number
  cy: number
  rx: number
  ry: number
}

export interface HighwayFret extends HighwayEllipse {
  colour: string
}

export interface HighwayStrike {
  x1: number
  y1: number
  x2: number
  y2: number
  /** Stroked rather than filled, so the width is the line's own. */
  width: number
}

export interface HighwayGlow extends HighwayEllipse {
  /**
   * The sprite the glow is drawn in, which is narrower than the glow and therefore cuts it off.
   * Drawn as the sprite's rectangle filled with the gradient, which is what the renderer shows.
   */
  x: number
  y: number
  width: number
  height: number
}

export interface HighwayShape {
  /** The highway plane, far edge first: the apron the lane sits on. */
  plane: string
  /** The lane floor, between the outer two rails. */
  bed: string
  /** One quad per lane. */
  lanes: string[]
  /** The lane boundaries, one more than there are lanes. */
  rails: string[]
  /** Beat lines across the plane, far to near. */
  beats: string[]
  /** The strike line the notes are hit on. */
  strike: HighwayStrike
  /** The light over it. */
  glow: HighwayGlow
  /** The fret rings sitting on it. */
  frets: HighwayFret[]
}

/**
 * Every line and shape the still lane is made of.
 *
 * Straight lines, and that is not an approximation: a perspective projection takes a straight line
 * in the world to a straight line on the screen, and every boundary here is straight on the plane.
 * So four corners draw a rail exactly, however many points anyone samples it at.
 */
export function highwayShape(lane: HighwayLane): HighwayShape {
  const pitch = lane.centres[1] - lane.centres[0]
  const rails = [
    ...lane.centres.map((c) => c - pitch / 2),
    lane.centres[lane.centres.length - 1] + pitch / 2
  ]
  const outer = [rails[0], rails[rails.length - 1]]
  const planeHalf = lane.planeWidth / 2
  const lineW = HIGHWAY_LINE_W * pitch

  const deep = (x0: number, x1: number): string => highwayQuad(x0, x1, PLANE_NEAR_Y, PLANE_FAR_Y)

  const beats: string[] = []
  const tileDepth = (PLANE_FAR_Y - PLANE_NEAR_Y) / TEXTURE_REPEAT
  for (let i = 0; i < TEXTURE_REPEAT * HIGHWAY_BEATS_PER_TILE; i++) {
    // Half a step in, so no beat line lands on the tile's own edge: the tile has to meet itself
    // when the renderer scrolls it, and this is where that puts them.
    const y = PLANE_FAR_Y - ((i + 0.5) * tileDepth) / HIGHWAY_BEATS_PER_TILE
    // Edge to edge of the plane rather than of the lane, which is how wide the texture draws them.
    beats.push(highwayQuad(-planeHalf, planeHalf, y - lineW / 2, y + lineW / 2))
  }

  // Everything on the strike line is on the sprite, so it is all at one depth and one scale.
  const scale = highwayScale(STRIKE_Y)
  const y = highwayProject(0, STRIKE_Y).y
  const at = (x: number): number => highwayProject(x, STRIKE_Y).x
  const strikeW = HIGHWAY_STRIKE_W * pitch * scale
  // The sprite is centred on the highway and cannot be placed anywhere else, so it spans the
  // wider of the two sides of the lane: the package's lanes are very slightly off centre.
  const spriteHalf = Math.max(-outer[0], outer[1]) * scale
  const spriteHalfHeight = (lane.strikeHeight / 2) * scale
  const rx = HIGHWAY_FRET_RX * pitch * scale

  return {
    plane: deep(-planeHalf, planeHalf),
    bed: deep(outer[0], outer[1]),
    lanes: lane.centres.map((_, i) => deep(rails[i], rails[i + 1])),
    rails: rails.map((r) => deep(r - lineW / 2, r + lineW / 2)),
    beats,
    strike: { x1: at(outer[0]), y1: y, x2: at(outer[1]), y2: y, width: strikeW },
    glow: {
      cx: at(0),
      cy: y,
      rx: HIGHWAY_GLOW_R * pitch * scale,
      // As tall as the sprite, which is how the gradient is drawn into it: a radial gradient
      // still lit where the image ends is a hard horizontal seam across the lane.
      ry: spriteHalfHeight,
      x: at(0) - spriteHalf,
      y: y - spriteHalfHeight,
      width: spriteHalf * 2,
      height: spriteHalfHeight * 2
    },
    frets: lane.centres.map((c, i) => ({
      cx: at(c),
      cy: y,
      rx,
      ry: rx * HIGHWAY_FRET_FLATTEN,
      colour: lane.frets[i]
    }))
  }
}

/**
 * The frame: the box a user sees, which is not the box the lane is projected in.
 *
 * The package's camera cannot be moved, and seen whole its lane is a narrow thing in the middle
 * of a wide black box: 36% of a 16:9 frame at the strike line, with the top 41% of the box above
 * the horizon and so empty. What can be moved is the box. The player element is laid out TALLER
 * than the frame it sits in, at the frame's own width, and the frame clips what hangs out of it.
 * The camera takes its aspect from the element, and in units of the element's height the
 * projection above does not change with that aspect, so making the element taller scales the
 * whole picture up about its own centre line and the frame's `overflow: hidden` is the crop.
 *
 * Laid out and not transformed. The renderer sizes its canvas from the element's `offsetHeight`,
 * which a CSS `transform` does not move, so a scaled element would be the small picture
 * stretched. A taller element is a bigger canvas and every pixel in the frame is one the
 * renderer drew.
 *
 * The two numbers that fix it are the approved design's, measured off its drawing of this lane
 * (a 320 by 190 box with the strike line from x 34 to 286 at y 164): how much of the frame's
 * width the lane takes at the strike line, and how far down the frame the strike line sits.
 * Everything else follows from the projection.
 */
export const HIGHWAY_FRAME_ASPECT = 16 / 9
export const HIGHWAY_FILL = 252 / 320
export const HIGHWAY_STRIKE_AT = 164 / 190

export interface HighwayCrop {
  /** The projected box's height, in frame heights. Its width is the frame's. */
  height: number
  /** How far the box's top edge is above the frame's, in frame heights. */
  above: number
  /** How far its bottom edge is below the frame's, in frame heights. */
  below: number
}

/**
 * The box that puts `lane` in the frame the way the design draws it.
 *
 * Two equations in two unknowns. The lane's width at the strike line is a fixed number of box
 * heights, so asking for it to be `HIGHWAY_FILL` of the frame's width gives the box's height;
 * the strike line is a fixed fraction of the way down the box, so asking for it at
 * `HIGHWAY_STRIKE_AT` of the frame gives where the box hangs.
 */
export function highwayCrop(lane: HighwayLane, aspect = HIGHWAY_FRAME_ASPECT): HighwayCrop {
  const pitch = lane.centres[1] - lane.centres[0]
  const laneWidth = pitch * lane.centres.length
  // In box heights: `highwayScale` is user units per world unit, and the box is HIGHWAY_HEIGHT.
  const laneAtStrike = (laneWidth * highwayScale(STRIKE_Y)) / HIGHWAY_HEIGHT
  const strikeDown = highwayProject(0, STRIKE_Y).y / HIGHWAY_HEIGHT
  const height = (HIGHWAY_FILL * aspect) / laneAtStrike
  const above = strikeDown * height - HIGHWAY_STRIKE_AT
  return { height, above, below: height - 1 - above }
}

/**
 * The cropped box as the two declarations that lay it out, in percentages of the frame.
 *
 * Anchored to the frame's bottom edge and not its top, because `bottom` and `height` are both
 * percentages of the frame's height and the width is simply the frame's: nothing here needs to
 * know how big the frame is, which is what lets the chart panel, the chart page and the player
 * bar's lane all use the one string.
 */
export function highwayCropStyle(crop: HighwayCrop): string {
  const pct = (n: number): string => `${Number((n * 100).toFixed(4))}%`
  return `height: ${pct(crop.height)}; bottom: ${pct(-crop.below)};`
}

/**
 * Where a point on the highway plane lands in the FRAME: (0, 0) top left, (1, 1) bottom right.
 *
 * `highwayProject` answers in the projected box. This is the same point after the crop, as a
 * fraction of what a user sees, which is the unit every "does it fit" question is asked in.
 */
export function highwayInFrame(
  x: number,
  y: number,
  crop: HighwayCrop,
  aspect = HIGHWAY_FRAME_ASPECT
): HighwayPoint {
  const p = highwayProject(x, y)
  return {
    // Across, the box and the frame share a centre and a width, and the projection is in box
    // heights: one box height is `crop.height` frame heights, which is that over `aspect` widths.
    x: 0.5 + ((p.x - HIGHWAY_WIDTH / 2) / HIGHWAY_HEIGHT) * (crop.height / aspect),
    y: (p.y / HIGHWAY_HEIGHT) * crop.height - crop.above
  }
}

export interface HighwayReach {
  /** The lane at the strike line, rail to rail, as fractions of the frame's width. */
  lane: [number, number]
  /** The same at the frame's top edge, which is where a note is first seen. */
  laneAtTop: [number, number]
  /** The strike line's row, as a fraction of the frame's height. */
  strike: number
  /** The fret rings: the leftmost edge, the rightmost edge and the lowest point of any of them. */
  frets: { left: number; right: number; bottom: number }
  /** The widest thing a note can be at the strike line: the full note span, edge to edge. */
  notes: [number, number]
  /**
   * How much of the lane's depth the frame shows, as a fraction of what the package draws notes
   * over. The frame's top edge cuts the far end off; this is what is left.
   */
  depthShown: number
}

/**
 * Where the things a user has to see land in the frame, for a given lane and crop.
 *
 * The crop is worked out for the five-fret lane and used for all three, so the question this
 * answers is whether the other two still fit: `highway.test.ts` asks it of each and holds every
 * number inside the frame. `noteSpan` is the package's own `NOTE_SPAN_WIDTH`, the width an open
 * note or a kick is drawn at, which is wider than the lane and is the widest note there is.
 */
export function highwayReach(
  lane: HighwayLane,
  crop: HighwayCrop,
  noteSpan: number,
  aspect = HIGHWAY_FRAME_ASPECT
): HighwayReach {
  const pitch = lane.centres[1] - lane.centres[0]
  const left = lane.centres[0] - pitch / 2
  const right = lane.centres[lane.centres.length - 1] + pitch / 2
  const mid = (left + right) / 2
  const at = (x: number, y: number): HighwayPoint => highwayInFrame(x, y, crop, aspect)

  // The world y the frame's top edge looks at: the row the box shows `crop.above` frame heights
  // down from its own top, turned back through the projection. `up / (2 * depth)` is the height
  // above the box's centre line in box heights, and both are linear in y, so it inverts exactly.
  const v = 0.5 - crop.above / crop.height
  // At or above the vanishing point the edge looks over the end of the plane, at nothing, and
  // the whole lane is in the frame: that is the uncropped box, whose top 41% is sky.
  const slope = COS_PITCH - 2 * v * SIN_PITCH
  const topY =
    slope > 0 ? CAMERA_Y + (CAMERA_Z * (SIN_PITCH + 2 * v * COS_PITCH)) / slope : Infinity
  const farthest = Math.min(NOTES_FAR_Y, topY)

  // Billboarded, so a ring is the same shape wherever it is: its radius across the frame, and
  // its flattened one down it.
  const boxHeights = (pitch * HIGHWAY_FRET_RX * highwayScale(STRIKE_Y)) / HIGHWAY_HEIGHT
  const rx = boxHeights * (crop.height / aspect)
  const ry = boxHeights * HIGHWAY_FRET_FLATTEN * crop.height
  const strike = at(0, STRIKE_Y).y

  return {
    lane: [at(left, STRIKE_Y).x, at(right, STRIKE_Y).x],
    laneAtTop: [at(left, farthest).x, at(right, farthest).x],
    strike,
    frets: {
      left: at(lane.centres[0], STRIKE_Y).x - rx,
      right: at(lane.centres[lane.centres.length - 1], STRIKE_Y).x + rx,
      bottom: strike + ry
    },
    notes: [at(mid - noteSpan / 2, STRIKE_Y).x, at(mid + noteSpan / 2, STRIKE_Y).x],
    depthShown: (farthest - NOTES_NEAR_Y) / (NOTES_FAR_Y - NOTES_NEAR_Y)
  }
}
