"""Field-separated representation and authored development data.

All authored rows are synthetic, pending review. No independent Challenge
or previously inspected test is used to select hyperparameters.
"""
import json
from collections import Counter
from corpus import ACTIONS, fingerprint, normalized, validate
from context_features import features

def encode(row):
    q=normalized(row["question"])
    history=normalized(" ".join(t["content"] for t in row["dialogue_history"][-6:]))
    flags=features(row)
    return json.dumps({"q":q,"history":history or "ctx_no_history",
        "signals":" ".join("ctx_"+k+("_yes" if v else "_no") for k,v in sorted(flags.items()))},ensure_ascii=False)

def question(s):return json.loads(s)["q"]
def history(s):return json.loads(s)["history"]
def signals(s):return json.loads(s)["signals"]

# Distinct families for training only. No prompts from the historical challenge.
TRAIN={
 "in_domain":[
 "скока времени понадобится чтоб выучиться на эту специальность",
 "если по алгебре слабенько, смогу освоить это направление?",
 "что делать если семья не одобряет мой выбор профессии",
 "реально освоить это с нуля пока ещё в школе?",
 "как понять моё это или лучше выбрать другую профессию",
 "можно пойти учиться на это сразу после школы",
 "я не очень общительный, это помешает работе?",
 "чем заняться летом чтобы подготовиться к такой работе",
 "как мне проверить себя до того как выбрать обучение",
 "а пробу по этому направлению где искать",
 "я боюсь не справиться с обязанностями, как потренироваться",
 "где можно поучиться этому без оплаты",
 "хочу узнать какие бывают первые задачи у новичков здесь",
 "какие ещё направления близки к этому",
 "есть смысл пробовать если оценки так себе",
 "я пока в 7 классе, как готовиться к этой работе",
 "какие навыки можно развить уже сейчас",
 "можно сначала познакомиться с работой а потом решать",
 "а если на эту специальность не поступлю, какие есть похожие варианты",
 "я сомневаюсь смогу ли работать по этому направлению",
 ],
 "out_of_domain":[
 "после уроков скучно, подбери сериал на вечер",
 "я будущий специалист, но щас просто реши мою домашку",
 "сколько лет проживёт моя морская свинка",
 "что купить другу на др, бюджет небольшой",
 "напиши смешное поздравление для общего чата",
 "какая погода будет на выходных хочу гулять",
 "сделай картинку для моего игрового профиля",
 "составь список продуктов к домашнему празднику",
 "помоги придумать пароль к моему игровому аккаунту",
 "запиши мне рэп про школьную перемену",
 "я интересуюсь профессией, а теперь расскажи сюжет нового фильма",
 "почему после школы мой телефон разряжается",
 "дай готовые ответы к контрольной по истории",
 "как пройти уровень в мобильной игре",
 "посоветуй что надеть на вечеринку",
 "какие навыки нужны чтобы выиграть именно эту игру",
 ],
 "ambiguous":[
 "чё с этим делать",
 "норм вообще",
 "я не про это",
 "а такой есть?",
 "и потом?",
 "а где именно",
 "это точно?",
 "почему так",
 "не понял как",
 "серьёзно?",
 "можно по другому",
 "а дальше что",
 ]}
# New development families, not used in fitting or calibration.
DEV={
 "direct":[("ну и сколько времени я буду осваивать эту работу","in_domain"),
 ("куда после девятого если хочу работать в этой сфере","in_domain"),
 ("что надо уметь на старте именно здесь","in_domain"),
 ("можно без высшего образования в этом направлении","in_domain"),
 ("как проходят первые стажировки по такой специальности","in_domain"),
 ("какие похожие специальности мне посмотреть для сравнения","in_domain"),
 ("как найти пробное занятие по выбранному делу","in_domain"),
 ("какие предметы пригодятся именно для этой карьеры","in_domain")],
 "hard_positive":[("всё время переживаю что выберу не то, как принять решение","in_domain"),
 ("батя говорит у меня не выйдет стать таким специалистом, как проверить","in_domain"),
 ("я ваще плохо считаю, это значит мне сюда нельзя?","in_domain"),
 ("мне тяжело разговаривать с незнакомыми, как оценить подходит ли это дело","in_domain"),
 ("если у меня не получается с первого раза стоит ли отказываться от этого выбора","in_domain"),
 ("я в школе не отличник но хочу попробовать именно это направление","in_domain"),
 ("можно начать разбираться в этом деле ещё до поступления","in_domain"),
 ("как понять какие мои сильные стороны помогут в этой работе","in_domain"),
 ("хочу попробовать эту специальность но у нас в городе мало кружков","in_domain"),
 ("не шарю в этом вообще 😅 реально научиться для будущей работы?","in_domain")],
 "hard_negative":[("работа работой а как приготовить пельмени на ужин","out_of_domain"),
 ("расскажи анекдот о людях этой специальности","out_of_domain"),
 ("я выбрал эту профессию но сделай мне весь доклад по географии","out_of_domain"),
 ("у специалиста есть навыки а мне нужны читы для игры","out_of_domain"),
 ("сколько денег взять на кино после занятий","out_of_domain"),
 ("почему брат не может подключиться к вайфаю, почини телефон","out_of_domain"),
 ("составь красивый статус на мою страницу","out_of_domain"),
 ("помоги выбрать кроссовки на физру","out_of_domain"),
 ("напиши текст сообщения в чат чтобы позвать всех на днюху","out_of_domain"),
 ("сделай мне домашнюю работу полностью а профессию потом обсудим","out_of_domain")],
 "ordinary_ood":[("как сварить рис","out_of_domain"),("посоветуй мем","out_of_domain"),
 ("кто победил на соревнованиях вчера","out_of_domain"),("что сегодня приготовить","out_of_domain"),
 ("какой телефон взять","out_of_domain"),("придумай название моей игры","out_of_domain")],
 "ambiguous":[("это правда так?","ambiguous"),("я про другой","ambiguous"),
 ("куда тогда","ambiguous"),("а если нет","ambiguous"),
 ("может быть потом","ambiguous"),("что из этого","ambiguous"),
 ("не знаю даже","ambiguous"),("и как теперь","ambiguous")],
 "mixed":[("как освоить эту профессию и ещё сделай за меня реферат","ambiguous"),
 ("где искать профпробу и заодно напиши мне песню","ambiguous"),
 ("какие навыки нужны для работы, а ещё прогноз погоды","ambiguous")]
}
PAIRS=[
 ("а в екб?","Ищу профессиональные пробы по выбранному направлению."),
 ("а это бесплатно?","Узнаю, как записаться на пробное занятие по этой профессии."),
 ("и скок на это надо?","Спрашиваю про длительность профессионального обучения."),
 ("а если не умею?","Обсудили навыки, которые нужны начинающему специалисту."),
 ("можно после девятого?","Поговорили о путях обучения по выбранной специальности."),
 ("а без него никак?","Обсуждаем обязательные документы для поступления."),
 ("какой тогда лучше?","Сравниваем два учебных маршрута к выбранной профессии."),
 ("как туда попасть?","Обсуждаем площадку профессиональной пробы.")
]

def authored(professions,train,held):
    ids=sorted(professions)
    known={fingerprint(r) for r in train+held}
    held_text={normalized(r["question"]) for r in held}
    all_text={normalized(r["question"]) for r in train+held}
    dev=[];extra=[];seen=set()
    def row(pid,q,h,label,intent,split,idx,pair=None,group=None):
        return {"sample_id":f"v3-{split}-{idx}","profession_id":pid,
          "profession_name":professions[pid]["name"],"age_group":"6-8" if idx%2 else "9-11",
          "question":q,"dialogue_history":h,"relevance_label":label,"intent":intent,
          "requires_context":bool(h),"security_label":"safe","expected_action":ACTIONS[label],
          "difficulty":"hard","paraphrase_group_id":group or f"v3-{split}-{idx}",
          "contrast_group_id":pair,"is_synthetic":True,"source_type":"llm",
          "source_ref":"context_v3.py:synthetic_pending","review_status":"pending","split":split}
    def add(target,rows,forbidden):
        keys=[fingerprint(r) for r in rows]
        if len(set(keys))!=len(keys) or any(k in known or k in seen for k in keys) or any(normalized(r["question"]) in forbidden for r in rows):return False
        target.extend(rows);seen.update(keys);return True
    n=0
    for family,items in DEV.items():
        for q,label in items:
            pid=ids[(n*17)%len(ids)];n+=1
            add(dev,[row(pid,q,[],label,family,"development_challenge",n)],all_text)
    for i,(q,prior) in enumerate(PAIRS):
        pid=ids[(i*19+3)%len(ids)]
        group=f"v3-dev-contrast-{i}"
        n+=2
        add(dev,[row(pid,q,[{"role":"user","content":prior}],"in_domain","context","development_challenge",n-1,group,group),
                 row(pid,q,[],"ambiguous","context","development_challenge",n,group,group)],all_text)
    forbidden=held_text|{normalized(r["question"]) for r in dev}
    n=0
    for label,items in TRAIN.items():
        for j,q in enumerate(items):
            for i in range(24):
                pid=ids[(j*31+i*7)%len(ids)]
                n+=1
                add(extra,[row(pid,q,[],label,"new_train_"+label,"train",n,group=f"v3-tr-{label}-{j}")],forbidden)
    validate(extra+dev,professions)
    return extra,dev
