# Chinese style guide

How Simplified Chinese is written on terrancehah.com and in Pacey. Read it
before adding or changing any Chinese.

## What is on

Only Pacey: the app and its landing page (`/zh/pacey`). The owner asked on
25 December 2026 for every other page to stay English, with the code kept. Do not
turn them on without asking. Their `/zh/` addresses redirect to the English pages,
and their files in `zh/` and `i18n/` are not built or checked.

OneCraft, the EdTech canvas, Philosophy Sphere and Biwa had a language switch of
their own before this. They keep it, and each remembers its own choice.

To turn the other pages on:

1. Set `PAGES_ON` to true in `scripts/build-zh-pages.py` and `js/site-lang.js`, and
   `TWINS_ON` in `projects/biwa-ride/biwa-i18n.js` (bump `SHELL_VERSION` there).
2. Take the `zh-off` comment markers out of the pages and `sitemap.xml`, keeping
   what is between them, and widen the line in `llms.txt`.
3. Remove the `/zh` redirects from `cloudflare/site/_redirects`, and the three in
   `vercel.json`, which `tests/check-zh-pages.py` still reads.
4. Run the commands below: English text changed since then needs its Chinese.

## Where the Chinese lives, and how to add it

| Surface | Chinese text | How it reaches the reader |
| --- | --- | --- |
| Written pages: root, articles, projects, Pacey landing, Biwa privacy and terms, RSS | `i18n/zh/<page>.json`; common strings in `i18n/zh/_shared.json` | `scripts/build-zh-pages.py` writes a twin under `zh/`, served at `/zh/...` |
| Text written by shared or page scripts | a `siteLang.add({...})` block in the same script (`js/footer.js` has its own few words) | `tr('English')` |
| Pacey app, one address | `pacey/pacey-zh.js` | `tr()`; `siteLang.translate()` for text already in `app.html`. Switched only by Language in Settings |
| Pacey coach text from the server | saved in English; the Chinese is made from it on request and kept separately | `coach()` in `pacey/pacey-i18n.js`, `translate` action in `api/coach-plan.py` |
| OneCraft, EdTech canvas, Philosophy Sphere, Biwa | their own language files | their own switch and their own remembered choice |

`js/site-lang.js` remembers the choice as `site-lang` in localStorage, and moves
a reader who chose Chinese from an English address to its twin, if that is on. Nobody is moved
by browser language. `styles/site-zh.css` and `pacey/pacey-zh.css` hold the
Chinese faces.

**Never edit `zh/` by hand.** After changing any English page:

```bash
python3 scripts/build-zh-pages.py --extract   # adds new English text to i18n/zh with ""
# fill in the empty values; "=" keeps the English on purpose
python3 scripts/build-zh-pages.py --write     # rebuild zh/
python3 tests/check-zh-pages.py
node tests/check-zh-strings.test.js           # text written by scripts
```

A layout-only change needs just `--write`, and so does a run of
`optimize-site-images.py --write`. For a new page: add it to `PAGES` in the
script, copy the `hreflang` block, `site-lang.js` tag and header switch from any
article, and add both addresses to `sitemap.xml`.

## The one test

Read the Chinese alone, without the English. If a reader in Shanghai could tell
it began as English, rewrite it. Keep what the sentence is for, not its words.

## Rules

1. **Rewrite, don't convert.** Change sentence order, merge or split sentences. An idiom, joke or slogan gets a Chinese one that does the same
   job, or a plain line. Never explain a joke.
2. **Never add or lose facts.** Numbers, dates, names, places, links, credits
   and the writer's opinions stay exact. If the English is vague, stay vague.
3. **Complete sentences, standard written Chinese.** Say 你, not 您. Every
   sentence says who and what: keep 你 or 你的 when it is about the reader, name
   the noun instead of ending on 的, keep the linking words (但, 因此, 如果, 说明).
   Advice starts with the verb, and sentences in a row do not all open with 你.
   Short is not a goal:
   连接 Garmin 看自己的。 is broken; 连接 Garmin 后可查看你自己的训练数据。 is right.
   No slangy shorthand in Pacey: 底子, 撑得住, 差一截, 够不上, 看不出来, 怎么看,
   练什么 as a heading. A failure is 加载失败，请重试, not 没能加载出来.
4. **Signs of translated Chinese to avoid:**
   - stacked 的; 被 where nobody is harmed; 进行/作出/予以 + verb
   - 当……的时候 at the start; 作为一个……; 对于……来说; 通过……来……; 基于
   - 一个/一种/一些 copied from "a/some"; 们 on things; 其 and 该
   - long clauses before the noun: turn them into a second short sentence
   - 是……的 around every description; 非常/十分 for each "very"
   - 旅程, 赋能, 打造, 助力, 解锁, 开启: advertising words
5. **Punctuation.** Full-width ，。：；？！（）“” in Chinese sentences. Titles of
   books, articles and films take 《》. Dash is ——, used rarely. No italics.
   Headings, labels and buttons end without 。
6. **Spacing.** One space between Chinese and Latin words or numbers: 跑了 12 公里,
   用 Garmin 记录. None around full-width punctuation, and none in dates:
   2026年3月30日.
7. **Numbers.** Arabic numerals for measures, dates, paces. 两 not 二 before a
   measure word.

## Terrance's voice (personal pages)

First person, honest, a bit self-mocking, curious. A runner and former tuition
teacher from Malaysia writing for himself first. Chinese should read like a
good personal blog or 公众号 post by one person: short sentences, spoken rhythm,
no lecture. Early articles (2021) are simple and earnest; keep them so, do not
upgrade them into essays. Fix grammar slips silently, never the ideas.

| English | Chinese |
| --- | --- |
| Terrance's Playground (site name) | Terrance 的游乐场 |
| Home / Articles / Projects / Playground | 首页 / 文章 / 项目 / 游乐场 |
| written on / updated on / added on (date) | 写于 / 更新于 / 添加于 |
| Photo by X | 摄影：X |
| Latest / More to come | 最新 / 未完待续 |
| tuition teacher / tuition centre | 补习老师 / 补习中心 |
| hiking / jungle trekking / camphike | 徒步 (a peak: 爬山、登山) / 丛林徒步 / 重装徒步露营 |
| Mount Kinabalu / Low's Peak | 京那巴鲁山 (first mention: 京那巴鲁山（当地华人叫“神山”）) / 罗氏峰 |
| Tok Nenek, Bubu, Yong Yap, TNBYY | keep |
| Kota Kinabalu / Sabah / Malaysia | 亚庇 / 沙巴 / 马来西亚 |
| muscle tension dysphonia (MTD) | 肌肉紧张性发声障碍（MTD） |
| self-taught programmer | 自学编程 (as a verb phrase) |
| edtech | 教育科技 |
| lesson plan / syllabus / rubric | 教案 / 教学大纲 / 评分标准 (评分量规 for specialists) |

## Pacey's voice

The coach chat is named Pacey AI 教练, in its title and tooltip only.

A calm, measured coach talking to one runner. Otherwise never AI, 人工智能, 算法, 分析,
维度, 生理, 系统, 智能 in the app. Short, direct, warm; no 加油 on every line, no
exclamation marks, no 亲. Titles are plain nouns: 训练重点, 评分说明, 整体情况. Buttons are verb + object and
say what happens: 同步到 Garmin, 保存目标. Errors say what went wrong and what to do
next, with no 抱歉 and no 出错了 alone: 训练数据读取失败，请重试。

### Running words

| English | Chinese |
| --- | --- |
| easy run / recovery run | 轻松跑 / 恢复跑 |
| long run (LSD) | 长距离 (LSD stays LSD) |
| tempo / tempo long | 节奏跑 / 长节奏跑 |
| intervals / speedwork | 间歇跑 / 速度训练 |
| race pace long | 比赛配速长距离 |
| threshold | 乳酸阈值 |
| warm-up / cool-down | 热身 / 放松跑 |
| rep / 6 x 400m / rest between reps | 组 / 6 × 400 米 / 组间休息 |
| goal pace / race pace / pace | 目标配速 / 比赛配速 / 配速 |
| faster / slower (pace) | 快 / 慢, 每公里快 10 秒 |
| trail run / road run | 越野跑 / 路跑 |
| hike / walk / ruck / strength | 徒步 / 步行 / 负重徒步 / 力量训练 |
| full marathon / half marathon | 全程马拉松 (spoken: 全马) / 半程马拉松 (半马) |
| race / race day / race week / course | 比赛 / 比赛日 / 比赛周 / 赛道 |
| race goal / target time / finish time | 比赛目标 / 目标成绩 / 完赛成绩 |
| personal best | PB, 个人最好成绩 |
| weekly mileage / volume | 周跑量 / 跑量 |
| back-to-back runs / tired legs | 连续两天跑 / 疲劳状态下 |
| hit the wall / bonk | 撞墙 |
| fade late / hold on | 后程掉速 / 顶住 |
| conversational effort | 能边跑边聊的强度 |
| comfortably hard | 有点吃力但能坚持 |
| cadence / stride | 步频 / 步幅 |
| elevation gain / loss / grade | 累计爬升 / 累计下降 / 坡度 |
| lap / split | 圈 / 分段 |
| phases: build / specificity / sharpen / taper | 基础期 / 专项期 / 冲刺期 / 减量期 |
| rest day / easier week | 休息日 / 减量周 |

### Pacey's own names

| English | Chinese |
| --- | --- |
| Race Readiness / Readiness (tab) | 备赛状态 / 状态 |
| Race Goal / Race Goal & Readiness | 比赛目标 / 比赛目标与状态 |
| Overview / Activities / Plan / Recap | 总览 / 活动 (Garmin's word) / 计划 / 复盘 |
| The Big Picture | 整体情况 |
| What to work on / Work on this first | 训练重点 / 优先提升 |
| Top strength / Biggest gap / limiter | 最大优势 / 最大短板 / 短板 |
| areas of fitness | 能力 (六项能力) |
| Lactate Threshold | 乳酸阈值 |
| Aerobic Endurance | 有氧耐力 |
| Running Economy | 跑步经济性 |
| Strength / Durability | 力量与耐受力 |
| VO₂max / Speed | 最大摄氧量与速度 |
| Fatigue Resistance | 抗疲劳能力 |
| Today's Metrics / Body & Recovery | 今日数据 / 身体与恢复 |
| Training Trends / Training Log / Calendar | 训练趋势 / 训练日志 / 日历 |
| Weekly Mileage / Pace Breakdown / Heart Rate vs Pace | 周跑量 / 配速分布 / 心率与配速 |
| Race Course / course file | 比赛赛道 / 赛道文件 (GPX) |
| body signals | 身体信号 |
| ahead / on track / behind / not proven | 进度超前 / 进度正常 / 落后 / 有待验证 |
| coach's read, insight | 教练点评 |
| Last Garmin sync | 手表上次同步 (the watch, never Pacey) |
| demo / sample runner | 演示 / 示例跑者 |

Garmin's own names, as its Chinese app has them: Body Battery 身体电量, HRV
心率变异性, Resting HR 静息心率, Stress 压力, Sleep 睡眠, Recovery 恢复时间, Fitness Age
体能年龄, VO₂max 最大摄氧量, Training Readiness 训练准备程度, Endurance Score 耐力分数.

Scale words: Excellent 优秀, Good 良好, Fair / Moderate 一般, Poor 偏低 (for a
person's state, never 差), High 高, Low 低, Balanced 平衡, Elevated 偏高.

### Units and dates

Beside a number in a tile, chart or table: km, /km, bpm, ms, m stay as they are;
hrs is 小时, days is 天, years is 岁 for age. In a sentence write 公里, 米, 小时. Paces
are 5:30 /km in tiles and 5:30 in sentences (配速 5:30). Dates and weekdays come
from `toLocaleDateString(siteLang.locale, …)`, never from a hand-made string.

## Kept in English everywhere

Terrance Hah, terrancehah.com, Pacey, Garmin, Garmin Connect, Strava, GitHub,
Notion, OneCraft, Travel-Rizz, Biwaichi, GPX, code, file names, race names the
runner typed, photographers' names, song and app names. In a `i18n/zh` file mark
these with `"="`.
