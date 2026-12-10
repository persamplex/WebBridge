"""Public operational summaries; never reconstruct hidden model reasoning."""
import re

def language(messages):
    for row in reversed(messages):
        if row.get("role")=="user":
            return "fa" if re.search(r"[\u0600-\u06ff]",row.get("content") or "") else "en"
    return "en"

class Activity:
    def __init__(self,messages):
        self.fa=language(messages)=="fa"
        self.seen=set()
    def line(self,key,en,fa):
        if key in self.seen:return ""
        self.seen.add(key)
        return (fa if self.fa else en)+"\n\n"
    def incoming(self,messages):
        names={}
        for row in messages:
            for call in row.get("tool_calls",[]):
                names[call["id"]]=call["function"]["name"]
        lines=[]
        for row in reversed(messages):
            if row.get("role")!="tool":break
            name=names.get(row.get("tool_call_id"),"tool")
            lines.append(self.line(("result",row.get("tool_call_id")),f"Reviewing the result from `{name}`…",f"در حال بررسی نتیجه `{name}`…"))
        return "".join(reversed(lines))
    def phase(self,p):
        phase=p.get("phase")
        phases={
          "queued":("Waiting for an available conversation slot…","در انتظار آزاد شدن ظرفیت گفتگو…"),
          "preparing":("Preparing the conversation…","در حال آماده‌سازی گفتگو…"),
          "waiting":("Waiting for the model’s response…","در انتظار پاسخ مدل…"),
          "compacting_context":("Fitting conversation to the model’s context limit…","در حال تنظیم حجم تاریخچه متناسب با ظرفیت مدل…"),
          "loading_tool_schema":("Loading the requested tool definition…","در حال دریافت تعریف ابزار موردنیاز…"),
          "repairing":("Correcting the response format…","در حال اصلاح ساختار پاسخ…"),
          "recovering":("Restoring the connection…","در حال بازیابی ارتباط…"),
        }
        if phase=="workflow":
            action=p.get("action","workflow");step=p.get("step");status=p.get("status")
            return self.line((phase,action,step,status),f"Workflow {action}: step {step}, {status}.",f"گردش کار {action}: مرحله {step}، وضعیت {status}.")
        if phase in phases:return self.line(phase,*phases[phase])
        return ""
    def calls(self,calls):
        return "".join(self.line(("call",c["id"]),f"Calling `{c['function']['name']}` through the client…",f"در حال فراخوانی `{c['function']['name']}` از طریق کلاینت…") for c in calls)
