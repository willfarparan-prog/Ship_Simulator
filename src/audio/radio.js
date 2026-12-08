// ---------------------------------------------------------------------------
// What you hear on the VHF: other stations' traffic on the channel you are
// listening to (and on 16 as well with dual watch), from time to time.
// Pure logic: it hands back the message; the game plays the squelch and
// the voice (audio/sound.js) and shows the words.
//
// Channel 16 is for calling and safety (the Coast Guard's broadcasts, boats
// hailing each other before they move to a working channel); 13 is ships
// talking bridge to bridge about passing; 12 and 14 are the port; 09 is
// boaters calling; 22A is the Coast Guard's working channel; WX is NOAA's
// weather broadcast, which never stops.
// ---------------------------------------------------------------------------

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const NAMES = ['Sea Breeze', 'Reel Therapy', 'Island Time', 'Blue Horizon', 'Knot Working', 'Salty Dog', 'Aqua Vita', 'Second Wind'];
const SHIPS = ['MSC Aurora', 'Maersk Kendal', 'Carnival Horizon', 'Seaboard Pride', 'Crowley Liberty', 'Overseas Tampa', 'Tropic Lissette'];

const CHATTER = {
  16: [
    () => `Securité, securité, securité. Coast Guard Sector Miami: a hazard to navigation, a partially submerged container, reported ${3 + Math.floor(Math.random() * 6)} miles east of Government Cut. Mariners keep a sharp lookout.`,
    () => `${pick(NAMES)}, ${pick(NAMES)}, ${pick(NAMES)} on one-six. Switch six-eight.`,
    () => `Coast Guard Sector Miami, this is ${pick(NAMES)}, radio check.`,
    () => `${pick(NAMES)}, Coast Guard Sector Miami: loud and clear. Please shift to channel two-two alpha for radio checks.`,
    () => `Pan-pan, pan-pan, pan-pan. Sport-fisher ${pick(NAMES)} has lost power ${2 + Math.floor(Math.random() * 5)} miles off Haulover, four people on board, requesting a tow.`,
    () => `Hello all stations, Coast Guard Sector Miami: the marine weather forecast will be broadcast on channel two-two alpha.`,
  ],
  13: [
    () => `${pick(SHIPS)} inbound at the sea buoy, ${pick(SHIPS)} outbound: one whistle, port to port.`,
    () => `Roger, port to port. ${pick(SHIPS)} back to one-three.`,
    () => `Security call: ${pick(SHIPS)}, ${['inbound', 'outbound'][Math.floor(Math.random() * 2)]} Government Cut with pilot on board. Concerned traffic please call.`,
    () => `Small boat off my starboard bow at the jetties, this is ${pick(SHIPS)}: I am restricted to the channel, please keep clear.`,
  ],
  12: [
    () => `Miami Pilots, ${pick(SHIPS)}: twenty minutes to the sea buoy.`,
    () => `${pick(SHIPS)}, Miami Pilots: pilot boat will meet you a mile east of the sea buoy, make a lee on your starboard side.`,
    () => `Port Miami Harbor control: ${pick(SHIPS)} cleared to the turning basin, berth ${1 + Math.floor(Math.random() * 9)}.`,
  ],
  14: [
    () => `${pick(SHIPS)} all fast, berth ${1 + Math.floor(Math.random() * 9)}. Thanks for the tugs.`,
    () => `Tug ${pick(['Biscayne', 'Bayside', 'Fowey', 'Cutler'])}, make fast on the port quarter.`,
  ],
  '09': [
    () => `${pick(NAMES)}, ${pick(NAMES)}, pick up nine.`,
    () => `Bayside Marina, this is ${pick(NAMES)}, requesting a transient slip for tonight, forty-two feet.`,
  ],
  '22A': [
    () => `${pick(NAMES)}, Coast Guard: say your position and the number of people on board.`,
    () => `Radio check, ${pick(NAMES)}: loud and clear.`,
  ],
  68: [() => `${pick(NAMES)}, you up? Fish are on the weed line at two hundred feet.`],
  69: [() => `Heading in at four, meet you at the sandbar.`],
  72: [() => `${pick(SHIPS)}, ${pick(SHIPS)}: we'll take your stern, thanks captain.`],
};

export class RadioChatter {
  constructor() {
    this.next = 8 + Math.random() * 20;
    this.wxNext = 0;
  }

  /**
   * Every frame. ch: the channel's name ('16', '13', 'WX1'...); dual: dual
   * watch on 16. Returns { ch, text, seconds } when a station comes on.
   */
  update(dt, ch, dual) {
    // The weather channel talks all the time, a block every few seconds.
    if (ch.startsWith('WX')) {
      this.wxNext -= dt;
      if (this.wxNext <= 0) {
        this.wxNext = 6;
        return { ch, text: null, seconds: 5.5, quiet: true };
      }
      return null;
    }
    this.next -= dt;
    if (this.next > 0) return null;
    // Busier on 16 and 13 than on the working channels.
    const listen = dual && ch !== '16' ? [ch, '16'] : [ch];
    const on = pick(listen);
    const lines = CHATTER[on];
    this.next = (on === '16' || on === '13' ? 35 : 60) + Math.random() * 60;
    if (!lines?.length) return null;
    const text = pick(lines)();
    return { ch: on, text, seconds: Math.min(9, 1.5 + text.length / 16) };
  }
}
