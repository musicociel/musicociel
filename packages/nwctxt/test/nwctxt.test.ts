import { describe, expect, it } from "vitest";
import { convertNwctxtToAbc, nwctxtToAbc } from "../src/index.js";

const source = `!NoteWorthyComposer(2.751)
|SongInfo|Title:"Conversion Test"|Author:"Test Author"
|AddStaff|Name:"Melody"|Label:"Melody"
|Lyrics|Placement:Bottom|Align:Start of Accidental/Note|Offset:0
|Lyric1|Text:"Morn-ing_ light\\n\\nSec-ond verse\\n"
|Clef|Type:Treble
|Key|Signature:F#,C#|Tonic:D
|TimeSig|Signature:4/4
|Tempo|Tempo:96
|Text|Text:"D"|Pos:8|Placement:AtNextNote
|Note|Dur:4th|Pos:-8
|Note|Dur:8th,Dotted|Pos:-5
|Chord|Dur:8th|Pos:-3,0
|Bar
|Rest|Dur:Half
|RestChord|Dur:Half|Dur2:Whole|Pos2:-8^
|Bar|Style:MasterRepeatClose
|Ending|Endings:2
|Note|Dur:Half|Pos:-3
|Note|Dur:Half|Pos:-3
|AddStaff|Name:"Left hand"|Label:"Left hand"
|Clef|Type:Bass
|Key|Signature:F#,C#|Tonic:D
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar
!NoteWorthyComposer-End
`;

describe("convertNwctxtToAbc", () => {
  it("converts metadata, staves, notes, rests, lyrics, repeats, and endings", () => {
    const { abc, warnings } = convertNwctxtToAbc(source);
    expect(warnings).toEqual([]);
    expect(abc).toContain("T:Conversion Test");
    expect(abc).toContain("C:Test Author");
    expect(abc).toContain("M:4/4");
    expect(abc).toContain("Q:1/4=96");
    expect(abc).toContain("K:D");
    expect(abc).toContain('V:1 clef=treble name="Melody"');
    expect(abc).toContain('V:3 clef=bass name="Left hand"');
    expect(abc).toContain('"D" A,4 D3 [FB]2 |');
    expect(abc).toContain("z8 z8 :|");
    expect(abc).toContain("x8 A,8- :|");
    expect(abc).toContain("[2 F8 F8 |]");
    expect(abc).toContain("w:Morn-ing~ light Sec-ond");
    expect(abc).not.toContain("w:Sec-ond verse");
  });

  it("writes triplets in representable ABC notation", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Triplets"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:8th,Triplet=First|Pos:0
|Note|Dur:8th,Triplet|Pos:1
|Note|Dur:8th,Triplet=End|Pos:2
|Note|Dur:4th|Pos:3
|Note|Dur:4th|Pos:4
|Note|Dur:4th|Pos:5
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("(3:2:3B2 c2 d2 e4 f4 g4");
    expect(abc).not.toContain("/3");
  });

  it("splits overlapping overlay durations into independent ABC overlay voices", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Overlap"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Chord|Dur:8th|Pos:0|Dur2:4th|Pos2:-1
|Chord|Dur:8th|Pos:1|Dur2:4th|Pos2:0
|Note|Dur:Half|Pos:2
|Note|Dur:4th|Pos:3
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("%%score (1 2)");
    expect(abc).toContain("V:1\nB2 c2 d8 e4 |");
    expect(abc).toContain("V:2\nA2 B4 x10 |");
  });

  it("treats a neutral NWC C key signature as C major", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Neutral key"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:C|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("K:C");
    expect(abc).not.toContain("K:F");
  });

  it("limits partial tuplets to their explicit extent", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Partial triplets"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:8th,Triplet=First|Pos:0
|Note|Dur:8th,Triplet=End|Pos:1
|Note|Dur:4th|Pos:2
|Note|Dur:4th|Pos:3
|Note|Dur:4th|Pos:4
|Note|Dur:4th|Pos:5
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("(3:2:2B2 c2 d4 e4 f4 g4");
  });

  it("keeps split-stem upper and lower voices on one ABC staff", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Split staff"
|AddStaff|Name:"Women"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Chord|Dur:4th|Pos:0|Dur2:4th|Pos2:-3
|Chord|Dur:4th|Pos:1|Dur2:4th|Pos2:-2
|Chord|Dur:4th|Pos:2|Dur2:4th|Pos2:-1
|Chord|Dur:4th|Pos:3|Dur2:4th|Pos2:0
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("%%score (1 2)");
    expect(abc).toContain('V:1 clef=treble name="Women"');
    expect(abc).toContain("V:2 clef=treble");
    expect(abc).toContain(
      '%musicociel-voice-name {"index":1,"name":"Women lower"}',
    );
    expect(abc).toContain("V:1\nB4 c4 d4 e4 |");
    expect(abc).toContain("V:2\nF4 G4 A4 B4 |");
  });

  it("uses stem directions to keep split voices synchronized", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Split handoff"
|AddStaff|Name:"Voices"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Chord|Dur:8th|Pos:0|Opts:Stem=Up|Dur2:8th|Pos2:-2
|Chord|Dur:8th|Pos:1|Opts:Stem=Up|Dur2:8th|Pos2:-2
|Chord|Dur:8th|Pos:2|Opts:Stem=Up|Dur2:8th|Pos2:-2
|Chord|Dur:8th|Pos:3|Opts:Stem=Up|Dur2:8th|Pos2:-2
|Chord|Dur:4th,Slur|Pos:-2|Opts:Stem=Down|Dur2:Half|Pos2:4
|Note|Dur:4th|Pos:-3|Opts:Stem=Down
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("V:1\nB2 c2 d2 e2 f8 |");
    expect(abc).toContain("V:2\nG2 G2 G2 G2 (G4 F4) |");
  });

  it("marks simple full-tune repeat counts for playback", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Repeat count"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar|Style:LocalRepeatClose|Repeat:3
!NoteWorthyComposer-End
`);

    expect(abc).toContain("%musicociel-repeat-passes 3");
  });

  it("preserves whitespace after trailing lyric hyphens", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lexical hyphen"
|AddStaff|Name:"Melody"
|Lyric1|Text:"tout- puissant Morn-ing\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:tout- puissant Morn-ing");
  });

  it("keeps blank-line lyric sections sequential rather than simultaneous", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lyric sections"
|AddStaff|Name:"Melody"
|Lyric1|Text:"First sec-tion\\n\\nNext line\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Bar
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:0
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:First sec-tion Next line");
    expect(abc.match(/^w:/gmu)).toHaveLength(1);
  });

  it("skips tied and slurred lyric beneficiaries", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Linked notes"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one two three four\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Half|Pos:0^
|Bar
|Note|Dur:Half|Pos:0
|Note|Dur:Half,Slur|Pos:1
|Bar
|Note|Dur:Half|Pos:2
|Note|Dur:Half|Pos:3
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("B8- | B8 (c8 | d8) e8 |");
    expect(abc).toContain("w:one * two * three");
  });

  it("accounts for rests before explicit lyric skips", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Rest before skip"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one two\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:0
|Rest|Dur:4th
|Note|Dur:4th|Pos:1|Opts:Lyric=Never
|Note|Dur:4th|Pos:2
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:one * * two");
  });

  it("accounts for rests across a bar before explicit lyric skips", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Rest across bar before skip"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one two\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:2/4
|Note|Dur:4th|Pos:0
|Rest|Dur:4th
|Bar
|Note|Dur:4th|Pos:1|Opts:Lyric=Never
|Note|Dur:4th|Pos:2
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:one * * two");
  });

  it("emits lyric line metadata using visible syllable positions", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lyric line metadata"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one two\\nthree four\\n\\nfive six\\n"
|Lyric2|Text:"alpha beta\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Half|Pos:0^
|Bar
|Note|Dur:Half|Pos:0
|Note|Dur:Half|Pos:1
|Bar
|Note|Dur:Half|Pos:2
|Note|Dur:Half|Pos:3
|Bar
|Note|Dur:Half|Pos:4
|Note|Dur:Half|Pos:5
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain(
      '%musicociel-lyrics {"paragraphBefore":false,"breaks":[{"at":2},{"at":4,"paragraph":true}]}\nw:one * two three four five six',
    );
    expect(abc).toContain(
      '%musicociel-lyrics {"paragraphBefore":true,"breaks":[]}\nw:alpha * beta',
    );
  });

  it("does not treat hyphenated source-line continuations as line breaks", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lyric continuation"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one-\\ntwo\\nthree four\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:1
|Note|Dur:4th|Pos:2
|Note|Dur:4th|Pos:3
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain(
      '%musicociel-lyrics {"paragraphBefore":false,"breaks":[{"at":2}]}\nw:one-two three four',
    );
  });

  it("uses standalone underscores as lyric skips", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lyric skips"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one _ two\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:0
|Note|Dur:4th|Pos:1
|Note|Dur:4th|Pos:2
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:one * two");
  });

  it("honors lyric overrides and does not let split-stem overlays steal syllables", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Lyric placement"
|AddStaff|Name:"Melody"
|Lyric1|Text:"one two three four five six\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Chord|Dur:8th|Pos:0|Dur2:4th|Pos2:0
|Note|Dur:8th|Pos:1
|Bar
|Note|Dur:4th|Pos:2|Opts:Lyric=Never
|Note|Dur:4th,Slur|Pos:3
|Note|Dur:4th|Pos:4|Opts:Lyric=Always
|Note|Dur:4th|Pos:5
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain("w:one two * three four five");
  });

  it("omits hidden staves and empty lyric lines", () => {
    const abc = nwctxtToAbc(`!NoteWorthyComposer(2.751)
|SongInfo|Title:"Visible staff"
|AddStaff|Name:"Melody"
|StaffProperties|Visible:Y
|Lyric1|Text:"one\\n"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar
|AddStaff|Name:"Hidden rhythm"
|StaffProperties|Visible:N
|Lyric1|Text:"\\n"
|Clef|Type:Bass
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar
!NoteWorthyComposer-End
`);

    expect(abc).toContain('name="Melody"');
    expect(abc).not.toContain("Hidden rhythm");
    expect(abc.match(/^w:/gmu)).toHaveLength(1);
  });

  it("converts standard major and minor key signatures", () => {
    const withKey = (signature: string, tonic: string) =>
      convertNwctxtToAbc(
        `!NoteWorthyComposer(2.751)\n|AddStaff\n|Clef|Type:Treble\n|Key|Signature:${signature}|Tonic:${tonic}\n|Note|Dur:Whole|Pos:0\n!NoteWorthyComposer-End\n`,
      ).abc;
    expect(withKey("Bb,Eb", "B")).toContain("K:Bb");
    expect(withKey("F#,C#", "B")).toContain("K:Bm");
    expect(withKey("", "C")).toContain("K:C");
  });

  it("reports unsupported NWCTXT objects without dropping the score", () => {
    const result = convertNwctxtToAbc(
      `!NoteWorthyComposer(2.751)\n|AddStaff\n|Clef|Type:Treble\n|MPC|Controller:vol|Style:Linear Sweep|Pt1:0,100\n|User|Class:Test\n|Note|Dur:Whole|Pos:0\n!NoteWorthyComposer-End\n`,
    );
    expect(result.abc).toContain("B16");
    expect(result.warnings).toEqual([
      "Unsupported NWCTXT objects omitted: MPC, User",
    ]);
  });

  it("returns the ABC source through nwctxtToAbc", () => {
    expect(nwctxtToAbc(source)).toBe(convertNwctxtToAbc(source).abc);
  });
});
