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
|Note|Dur:Whole|Pos:-3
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
    expect(abc).toContain('V:2 clef=bass name="Left hand"');
    expect(abc).toContain('"D" A,4 D3 [FB]2 |');
    expect(abc).toContain("z8 z8 & x8 A,16- :|");
    expect(abc).toContain("[2 F16 |]");
    expect(abc).toContain("w:Morn-ing~ light");
    expect(abc).toContain("w:Sec-ond verse");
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
