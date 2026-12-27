"""Offline design experiment. Only synthetic input. No project paths or API clients."""
from copy import deepcopy
from pathlib import Path
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[4]))
from maw.project import normalize_project
from maw.project_tracks import get_main_track
from maw.project_mutations import replace_main_segments
from maw.postprocess_ai_cleanup_items import scoped_item_ranges, verified_scope_indices, active_deleted_items
from maw.postprocess_ai_cleanup import _build_gap_remove
from maw.postprocess_resegment import source_units
from maw.postprocess_annotations import write_annotations
from maw.postprocess_translation import attach_translation_project
from maw.project_io import serialize_mosp


def line(identifier, t, words):
    cue = dict(id=identifier, start=t[0], end=t[-1], text="".join(words))
    if len(t) > 2:
        cue["items"] = [dict(text=w, start=t[i*2], end=t[i*2+1]) for i,w in enumerate(words)]
    return cue


SAMPLE=normalize_project({
    "schema":"moy.asr.project.v2",
    "bilingual":{"display_mode":"both"},"timebase":{"unit":"milliseconds","fps":30},
    "tracks":[{"id":"main","role":"main","language":"zh","name":"主字幕","enabled":True,"segments":[
        line("s01",[1000,1270,1270,1840,1840,3200],["用","奥卡","管理剪辑任务。"]),
        line("s02",[4200,4810,4810,5620,5800,6460,6460,7430],["先导入","录音，","再检查","时间码。"]),
        line("s03",[8300,8610,8610,9000,9000,9880],["我们","我们","试一遍。"]),
        line("s04",[11100,13600],["检查完毕，开始导出。"])
    ]}],"bindings":[],"subtitle_groups":{"next_id":1,"color":[],"sticker":[]}
})
OPS={
  1:dict(op="replace_item",cue="c1",item="w2",expected="奥卡",text="Orca"),
  2:dict(op="split_after",cue="c2",item="w2"),
  4:dict(op="skip_echo",cue="c3",item="w1"),
  8:dict(op="flag_review",cue="c4",reason="没有字词时间码，请回听并确认「检查完毕」后的断点。"),
  16:dict(op="split_after",cue="c4",item="w1")
}
ENGLISH=["Use Orca to manage editing tasks.", "Import the recording first, then check the timecodes.", "Let's, let's give it a try.", "All checked. Start exporting."]


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def resolve(snapshot, calls, allowed):
    """Small proof for this fixture only. Never mutate the base or execute model code."""
    require(snapshot==SAMPLE, "stale or unsupported snapshot")
    project=deepcopy(snapshot)
    main=get_main_track(project)
    before={f"c{i}":r for i,r in enumerate(main["segments"],1)}
    changed={}
    for call in calls:
        require(type(call) is dict and all(type(v) is str for v in call.values()), "invalid fields")
        op=call.get('op')
        require(op in allowed and op in {x['op'] for x in OPS.values()}, "not allowed")
        require(set(call)==next(set(x) for x in OPS.values() if x['op']==op),"unexpected argument")
        key=call["cue"]
        require(key in before and key not in changed,"unknown or conflicting cue")
        cue=deepcopy(before[key])
        changed[key]=[cue]
        if op=="flag_review":
            warnings=write_annotations(project,before,[dict(kind="review",source_ids=[key],message=call["reason"])],"demo")
            require(not warnings,"bad note")
            continue
        units=source_units(cue,0)
        require(all(u.item is not None for u in units),"no verified word boundaries")
        items=cue['items']
        require(''.join(x['text'] for x in items)==cue['text'],"inexact mapping")
        n={f"w{i+1}":i for i in range(len(items))}.get(call['item'])
        require(n is not None,"unknown item")
        if op=="replace_item":
            require(items[n]['text']==call['expected'] and call['text'].strip() and len(call['text'])<=40,"text mismatch")
            items[n]['text']=call['text']
            cue['text']=''.join(x['text'] for x in items)
        if op=="split_after":
            require(n+1<len(items),"cannot split after final item")
            right=deepcopy(cue)
            right.pop('id')
            for part,group in [(cue,items[:n+1]),(right,items[n+1:])]:
                part['items']=group
                part['text']=''.join(x['text'] for x in group)
            cue['end']=items[n]['end']
            right['start']=items[n+1]['start']
            changed[key].append(right)
        if op=="skip_echo":
            require(n+1<len(items) and items[n]['text']==items[n+1]['text']=="我们","not the sample repetition")
            ranges=scoped_item_ranges(cue,[n])
            require(len(ranges)==1 and list(verified_scope_indices(ranges[0],cue))==[n],"unsafe gap")
            project['gap_remove']=_build_gap_remove(project,ranges)
            require(active_deleted_items(project,items,segment=cue)==[n],"unexpected gap")
    replace_main_segments(project,[seg for k,r in before.items() for seg in changed.get(k,[r])])
    return json.loads(serialize_mosp(project))


def build():
    out={}
    allowed={x['op'] for x in OPS.values()}
    base=deepcopy(SAMPLE)
    for mask in range(16):
        candidate=resolve(base,[OPS[i] for i in [1,2,4,8] if mask&i],allowed)
        segs=get_main_track(candidate)['segments']
        assert len(segs)==4+bool(mask&2)
        assert segs[0]["text"]==("用Orca管理剪辑任务。" if mask&1 else "用奥卡管理剪辑任务。")
        if mask&2:
            assert segs[1]['end']==5620 and segs[2]['start']==5800
            assert segs[1]['text']+segs[2]['text']==get_main_track(base)['segments'][1]['text']
        assert segs[-2:]==get_main_track(base)['segments'][-2:]
        assert bool(candidate.get('markers'))==bool(mask&8)
        assert bool(candidate.get('gap_remove'))==bool(mask&4)
        assert normalize_project(candidate)==candidate
        out[mask]=candidate
    tr=deepcopy(base)
    for row,text in zip(get_main_track(tr)['segments'],ENGLISH):
        row['text']=text
        row.pop('items',None)
    out[32]=json.loads(serialize_mosp(attach_translation_project(base,tr,target='en')))
    assert len(out[32]['bindings'])==4 and get_main_track(out[32])==get_main_track(base)
    tests=[
        (base,[OPS[16]],allowed),
        (base,[{**OPS[2],"start":"5.6"}],allowed),
        (base,[OPS[1]],set()),
        (base,[OPS[1],OPS[1]],allowed),
        (base,[{**OPS[1],"expected":"别的文字"}],allowed),
        (base,[OPS[2],{**OPS[4],"item":"w2"}],allowed),
        (base,[{**OPS[2],"cue":"c99"}],allowed),
        (base,[{**OPS[2],"item":"w4"}],allowed),
        ({**base,'stale':True},[OPS[1]],allowed),
        (base,[{"op":"write_file"}],allowed)
    ]
    for snap,calls,permissions in tests:
        try:
            resolve(snap,calls,permissions)
        except ValueError:
            pass
        else:
            raise AssertionError(calls)
    assert base==SAMPLE
    print(json.dumps({"outputs":out,"commands":OPS},ensure_ascii=True))



if __name__=='__main__':
    build()
