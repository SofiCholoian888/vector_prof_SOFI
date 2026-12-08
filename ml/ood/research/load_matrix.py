"""Local-only HTTP load matrix with controlled backpressure and recovery."""
import argparse, asyncio, json, resource, secrets, threading, time
from collections import Counter
from pathlib import Path
from threading import BoundedSemaphore
import numpy as np
from corpus import HERE, dump_json
from serve import Classifier,OodHTTPServer,make_handler

def stats(x):
    return dict(zip(["p50","p95","p99","max"],map(float,np.percentile(x,[50,95,99,100])))) if x else {}
async def call(port,token,payload=None):
    start=time.perf_counter();writer=None
    try:
        async with asyncio.timeout(8):
            reader,writer=await asyncio.open_connection("127.0.0.1",port)
            if payload is None:request=b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
            else:
                body=json.dumps(payload,ensure_ascii=False).encode()
                request=b"POST /classify HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nAuthorization: Bearer "+token+b"\r\nContent-Length: "+str(len(body)).encode()+b"\r\n\r\n"+body
            writer.write(request);await writer.drain()
            header=await reader.readuntil(b"\r\n\r\n");status=int(header.split()[1])
            length=next(int(line.split(b":",1)[1]) for line in header.split(b"\r\n") if line.lower().startswith(b"content-length:"))
            obj=json.loads(await reader.readexactly(length))
            return status,(time.perf_counter()-start)*1000,obj
    except Exception as exc:
        return "transport_"+type(exc).__name__,(time.perf_counter()-start)*1000,{}
    finally:
        if writer is not None:writer.close()

async def execute(server,token,fixtures):
    results=[]
    for clients in [1,5,10,20,50,100,200,500]:
        # One simultaneous burst at each scale. Report connection failures as errors.
        start=time.perf_counter();cpu=time.process_time()
        out=await asyncio.gather(*(call(server.server_port,token,fixtures[i%len(fixtures)]) for i in range(clients)))
        seconds=time.perf_counter()-start
        counts=Counter(str(s) for s,_,_ in out)
        good=[t for s,t,_ in out if s==200]
        rejected=[t for s,t,_ in out if s==503]
        recovery=await call(server.server_port,token,fixtures[0])
        health=await call(server.server_port,token)
        entry={"clients":clients,"requests":clients,"status_counts":dict(counts),"rps":clients/seconds,
          "success_rps":len(good)/seconds,"elapsed_ms":seconds*1000,"all_latency_ms":stats([t for _,t,_ in out]),
          "success_latency_ms":stats(good),"capacity_rejection_ms":stats(rejected),
          "transport_errors":sum(v for k,v in counts.items() if k.startswith("transport_")),
          "process_cpu_seconds":time.process_time()-cpu,"process_peak_rss_mib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,
          "recovery_classify_status":recovery[0],"recovery_health_status":health[0],"recovery_ms":recovery[1]}
        results.append(entry);print("OOD_MATRIX",json.dumps(entry),flush=True)
    return results

def run(artifact,output):
    started=time.perf_counter();model=Classifier(artifact);cold_ms=(time.perf_counter()-started)*1000
    token=secrets.token_urlsafe(32).encode()
    server=OodHTTPServer(("127.0.0.1",0),make_handler(model,token,BoundedSemaphore(8)))
    t=threading.Thread(target=server.serve_forever,daemon=True);t.start()
    p=next(iter(model.professions))
    base={"profession_id":p,"grade":9,"history":[]}
    fixtures=[{**base,"question":q} for q in ["Сколько учиться?","Что такое эта профессия?","а где?", "Расскажи смешную историю","Как понять, подходит ли мне выбранное направление?", "Я учусь в школе и хочу подробно разобраться в задачах новичка, первых занятиях и полезных навыках для этой профессии."]]
    fixtures.append({**base,"question":"А это сложно?","history":[{"question":"Какие навыки нужны?","answer":"В карточке есть перечень навыков."}]})
    try:
        report={"scope":"local HTTP service, classifier and load client in same process; no gateway; no production",
            "model":model.manifest["model_version"],"cold_load_ms":cold_ms,"model_accepted":model.manifest["accepted"],
            "matrix":asyncio.run(execute(server,token,fixtures))}
        report["recovered_all"]=all(x["recovery_classify_status"]==200 and x["recovery_health_status"]==200 for x in report["matrix"])
        dump_json(output,report)
        print("OOD_MATRIX_FINAL",json.dumps({"model":report["model"],"cold_load_ms":cold_ms,"recovered_all":report["recovered_all"]}),flush=True)
        if not report["recovered_all"]:raise RuntimeError("local recovery failed")
    finally:server.shutdown();server.server_close();t.join()

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--artifact",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args();run(a.artifact,a.output)
