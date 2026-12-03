---
name: game-character-sheet
description: 用户给出一张已认可的角色图，要做 3D 建模参考时使用：用 GPT 出图做严格正面 A 字站姿设定图、拆分部件图（身体、手脚、配饰、头发）和可选的侧面、背面视图，逐张检查角度并记录清单。
---

# 角色设定图与部件拆分

把用户认可的一张角色图，做成一套能直接拿去建模的参考图：一张严格正面的 A 字站姿全身图，加上从它拆出来的各个部件，需要时再补侧面和背面。

这是一套"出图 + 逐张检查"的流程，不包含自动建模。贴图、绑骨、生成模型都是之后的单独任务。

改编自 Mr. Mak 技能包的 character-sheet-pipeline（MIT 许可），出图服务换成了 GPT（通过 Codex CLI）。

## 先读懂这几条

- **用户给的图是唯一标准。** 脸、比例、配色、服装、配饰都以它为准，不重新设计，不添加原图没有的装备。
- **一切以"严格正面"为准。** 部件图、配饰图也要正面朝向，不要 3/4 侧身的"展示角度"。侧面和背面只在用户要求时另做。
- **先出一张，认可后再批量。** 正面设定图是后面所有部件的来源，必须先让用户确认人物和姿势没问题，再拆部件。
- **已经认可的范围不重复请示。** 用户批准过的部件清单和张数，直接做完。
- **可选项默认不做。** 侧面、背面视图要用户点头才做；转台视频目前没有可用的视频生成服务，不做。

## 工具：谁做什么

| 工作 | 谁来做 | 怎么做 |
|---|---|---|
| 出图 | GPT | Claude：AI Bridge 的 `gpt_image`，`images` 里附参考图，`out_dir` 填保存文件夹。GPT（Codex）自己：内置出图，附上参考图。其他终端型 agent：运行 `codex exec -i <参考图> "$imagegen ..."` |
| 看图检查角度 | 负责这次任务的 AI 自己看图；需要第二意见时用 `ask_gpt` 附图 | 按下面"检查规则"逐条判断 |
| 写角色描述、润色提示词 | 主控 AI 自己；拿不准时可请 Gemini 给第二意见 | 只是可选，小事不调用 |

**关于 GPT 的一个已知弱点：** 原作者的经验是，GPT 做"一张图里拼多个视角"很稳，但做"单人严格正面"时，比 Nano Banana Pro 更容易偏成 3/4 侧身。我们只有 GPT 可用，所以第 5 步的角度检查必须做，不能省。

出图消耗用户 ChatGPT 账号的额度。每批开始前说明要出几张，结束后报告实际出了几张、重试了几次。

## 保存位置

使用用户指定的项目文件夹。不知道就先问，不要自己另选。建议的结构：

```
<项目>/角色设定/<角色名>/
  00_源图/        用户给的原图（只读，不改）
  01_正面设定图/   front_apose.png、multiview_sheet.png
  02_部件/        torso.png、legs.png、hands.png、hat.png ……
  03_多视角/       torso_side.png、torso_back.png ……
  清单.json        每张图的提示词、参考图、检查结论、是否认可
```

文件名用英文小写加下划线，便于引擎和脚本使用。

## 流程

### 1. 看原图，列部件清单

仔细看用户给的图，整理两样东西：

- **角色描述**（之后填进每段提示词的 `{CHARACTER_DESCRIPTION}`）：性别特征（明显时）、大致年龄、画风（写实 / 风格化 / 动漫 / 赛璐璐 / Q 版等）、主要服装、主要配饰、配色。用英文写。
- **部件清单**：身体四件（躯干、双腿、双臂、头部）、成对部件（手 / 手套、脚 / 靴子）、配饰（帽子、武器、背包、披风、首饰等）、头发。

头发默认要拆，除非角色光头、头发完全被帽子或兜帽遮住，或用户明确不要。原因是生成模型和图转 3D 工具最处理不好头发，单独拆出来对后续帮助最大。

把清单发给用户确认：要拆哪些、哪些不要、需不需要侧面和背面。用户确认过的内容记进清单文件。

### 2. 正面 A 字设定图（最关键的一张）

用下面的"提示词 A"，附上用户原图出一张。要求：正方形，最大可用尺寸，白底，平光。

逐条检查（见"检查规则·正面"），全部过关后发给用户确认人物和姿势。**用户确认之前不要拆部件。**

### 3. 多视角设定图（可选，给人看的）

用"提示词 B"，附原图和第 2 步的正面图，出一张横版图：正面、侧面、背面三个全身视图，配饰单独摆在旁边并标名字。

这张图是给用户核对部件清单、给后面做侧面和背面时参照用的，**不作为拆部件的来源**。拆部件永远以第 2 步的正面图为准。GPT 做这种多视角拼版正好是强项。

### 4. 拆部件

每个部件单独一张图，都以第 2 步认可的正面图作为参考图附上，用"提示词 C"加对应的部件说明。

- 保持正面图的镜头和姿势，不能转角度，不能把部件画成"展示照"。
- 成对部件（双手、双靴）画在同一张图里：左边是左、右边是右，两只角度完全一致，可以拉近看细节。
- 配饰单独成图，不出现身体；朝向就是它戴在正面角色身上时的朝向。
- 头发单独成图，不要头和脸，发丝和空气交界处保留柔和边缘。

部件之间互不依赖时，用 `gpt_image` 的批量参数并行出图（并发 2 张）。

### 5. 逐张检查，必要时重试

每张图都按"检查规则"判断，结论记为三种：

- **通过**：直接采用。
- **小问题**（轻微歪头、轻微透视，但仍能当正交参考用）：采用，在清单里标"带警告采用"，写明原因。
- **不合格**（身体转了角度、出现 3/4、身体扭转、露出背面）：不能用，重试。

重试规则：

1. 第 1 次重试：用"提示词 D（纠偏）"，把检查发现的具体问题写进去，不要原样重发。
2. 第 2 次重试：再加强一次纠偏措辞。
3. 还不合格就停下：把三次结果和原因给用户看，让用户选择"勉强采用最好的一张"、"给出具体修改意见再试一次"或"跳过这个部件"。不要无限重试消耗额度。

### 6. 侧面和背面（用户要求时才做）

默认建议：身体四件加头发，各做侧面和背面。先把这个建议和预计张数告诉用户，等用户回复：

- "默认"：按默认做
- "加：某某"：配饰也做
- "去掉：某某"：不做这几个
- "只要侧面"：不做背面
- "都不要"：跳过

用"提示词 E"，附正面设定图和对应部件的正面图。侧面必须是正好 90°，背面必须是正好 180°，A 字姿势保持不变。

### 7. 交付

交付内容：

- 文件夹里的全部图片
- `清单.json`：每张图的部件名、类别、提示词、参考图、尝试次数、每次的检查结论和原因、最终采用的文件、是否用户认可
- 一段简短说明：哪些已认可、哪些带警告、哪些还等用户决定

明确区分"已出图""检查通过""用户认可"三种状态。建模、贴图、绑骨是之后的任务。

## 检查规则

### 正面（第 2 步的设定图和第 4 步所有部件）

| 检查项 | 合格标准 | 不合格的严重程度 |
|---|---|---|
| 身体正对镜头 | 左右两侧宽度相等，没有水平方向的转动 | 不合格 |
| 没有 3/4 角度 | 不是介于正面和侧面之间的角度（最常见的偏差，要严查） | 不合格 |
| 没有身体扭转 | 没有扭胯、扭肩，头没有相对胸口转向 | 不合格 |
| 没有露出背面 | 看不到任何背部表面 | 不合格 |
| 平视镜头 | 没有仰拍、俯拍、明显透视 | 一般算小问题 |
| 画面干净 | 白底、主体完整、关键部分没被裁掉 | 一般算小问题 |

设定图还要额外确认：全身从头到脚完整；真正的 A 字姿势（手臂向下外展约 45°，不是 T 字平举，也不是垂在身侧）；掌心朝前；脚尖朝前；地面没有阴影；和原图是同一个人（脸、服装、配饰一致）。

### 侧面

正好 90° 侧面，没有偏向正面或背面的 3/4；A 字姿势与正面图一致；画面干净。

### 背面

正好 180° 背对镜头，两肩从背后看等宽；看不到任何脸部；A 字姿势保持；画面干净。

## 提示词

`{...}` 处替换成实际内容。每段后面的 Avoid 一行是反向要求，原样附在提示词末尾。

### 提示词 A：正面 A 字设定图（附：用户原图）

```
A clean character reference sheet of {CHARACTER_DESCRIPTION}, full body visible from head to toe, standing in a relaxed A-pose. STRICT FRONT VIEW — the character faces the camera directly, dead-on, NO three-quarter angle, NO rotation, NO tilt of the body. Both shoulders fully visible at equal width. Both feet equally visible at equal angle. Eyes look directly at the camera. Camera at eye-level, orthographic-style framing, zero perspective distortion. Arms angled about 45 degrees down-and-out from the torso (A-pose), palms facing the camera, fingers relaxed. Legs shoulder-width apart, weight evenly on both feet, toes pointing forward at the camera. Pure white background (#FFFFFF), no shadow on the ground, no ground plane. Neutral diffuse studio lighting — soft and even, no rim light, no side key light, no cinematic mood, no colored gels. Match the character's identity, proportions, color palette and accessories EXACTLY from the reference image. Preserve face identity. Sharp focus on the entire silhouette. Reference-grade clarity for 3D modeling.

Avoid: three-quarter view, 3/4 angle, body rotation, body twist, contrapposto, hero pose, dynamic pose, looking away, closed eyes, head tilt, shoulder tilt, asymmetric stance, foreshortening, perspective distortion, environment, props not in the reference, shadow on the ground, rim lighting, motion blur, depth of field, cropped limbs, missing parts, duplicate limbs.
```

### 提示词 B：多视角设定图（附：用户原图 + 正面设定图；横版 3:2）

```
A clean orthographic character sheet of {CHARACTER_DESCRIPTION}, landscape composition, white background (#FFFFFF) throughout. Show the character in THREE views, each in A-pose, laid out left to right:
1. FRONT view (left third) — strict front, dead-on, full body head to toe, identical to the attached strict-front sheet.
2. SIDE view (middle third) — exact 90-degree profile (camera sees the character's left side), A-pose held, full body, feet on the same ground line as the front view.
3. BACK view (right third) — facing directly away from the camera, A-pose, full body, feet on the same ground line.
To the right of the figures, lay out the separable accessories as ISOLATED objects on the same white background: {ACCESSORY_LIST}. Draw each cleanly, large enough to read all detail, with its name in small caption text below it.
Neutral flat lighting, no shadow on the ground. Identity, proportions, colors and accessories match the reference EXACTLY in all three views — verifiably the same character.

Avoid: different faces or proportions between views, different outfit or colors, overlapping views, cropped views, environment, shadow gradient, dramatic lighting, perspective camera, missing or merged accessories, missing labels.
```

没有可拆的配饰时，删掉"lay out the separable accessories"那一句。

### 提示词 C：部件（附：正面设定图）

通用开头：

```
Reference the attached strict-front A-pose character sheet. Render ONLY {PART_INSTRUCTION} of the same character. STRICT FRONT VIEW — dead-on to the camera, no rotation, no tilt, no three-quarter angle, exactly the same A-pose orientation as the sheet. White background (#FFFFFF), neutral flat lighting. Same art style, same colors, same materials and wear as the sheet. Sharp focus, reference-grade clarity.
```

`{PART_INSTRUCTION}` 按部件替换，并把对应的补充要求接在后面：

| 部件 | PART_INSTRUCTION 与补充要求 |
|---|---|
| 躯干 | `the torso, from the base of the neck down to the top of the hips` + `Both shoulders equal width. Clean cuts at the neck and at the hips, nothing dangling off the cuts.` |
| 双腿 | `the lower body, from the top of the hips down to the soles, both legs together` + `Both legs at equal angle, toes pointing at the camera. Include pants or leg armor exactly as on the sheet. Clean cut at the hip line.` |
| 双臂 | `both arms, from the shoulder cap down to the wrist, side by side` + `Both arms at the exact A-pose angle of the sheet (about 45 degrees from the torso, palms facing the camera). Include sleeves or bracers. Clean cuts at shoulder and wrist. Hands NOT included.` |
| 头部 | `the head and neck` + `Face dead-on, eyes looking at the camera, no head or chin tilt, neutral expression (mouth closed, eyes open). From the top of the head to the base of the neck, hair included as on the sheet. Same face, age, skin tone, eye color and hair color. Clean cut at the base of the neck.` |
| 双手 / 手套 | `both hands as a labeled pair, close-up framing` + `Palms facing the camera dead-on, fingers relaxed and slightly spread. Left hand on the left of the frame, right hand on the right, both at the SAME angle. No outer-side view, no palm tilt. Include gloves, rings or hand armor exactly as on the sheet.` |
| 双脚 / 靴子 | `both feet or boots as a labeled pair, close-up framing` + `Toes pointing at the camera, both seen dead-on from the front. Left on the left, right on the right, same angle. No side angle, no hero shot. Include straps and buckles as on the sheet.` |
| 不对称的一对 | `the {LEFT_ITEM} and the {RIGHT_ITEM} as a labeled pair, close-up framing` + `Both at the same strict-front angle; label which is left and which is right.` |
| 帽子 / 头盔 | `the {HAT_DESCRIPTION}, isolated` + `Shown head-on as it would sit on the front-facing character's head. No tilted-back hero shot. No character wearing it.` |
| 武器 | `the {WEAPON_DESCRIPTION}, isolated` + `Front face to the camera, full length visible, like a technical front orthographic reference. No showcase angle.` |
| 背包 / 挂件 | `the {ITEM_DESCRIPTION}, isolated` + `Front face dead-on, the way it hangs on the front-facing character. Same hardware, wear and patina.` |
| 披风 / 长袍 | `the {GARMENT_DESCRIPTION}, isolated` + `Laid flat or hanging on an invisible stand, silhouette dead-front. Same trim and wear.` |
| 首饰 / 小挂饰 | `the {JEWELRY_DESCRIPTION}, isolated` + `Macro close-up, front face to the camera. Same metal, stones and finish.` |
| 头发 | `the hair, isolated, as if lifted off the head and floating in space` + `Same front-facing angle as the head on the sheet. Include every strand, braid, accessory or extension visible from the front. Soft alpha-style edges where hair meets the air. Same color, highlights and shine. No head, no face, no body.`（另附头部图，如果已有） |

各部件通用的 Avoid：

```
Avoid: three-quarter view, 3/4 angle, rotation, body twist, head tilt, shoulder tilt, profile view, back view, perspective distortion, foreshortening, different pose, dramatic lighting, rim light, depth of field, environment, background, shadow on the ground, extra limbs, costume changes, hero shot, glamour shot. For accessories also: no body parts visible, no hands holding it. For pairs also: no different angles between the two items. For hair also: no hard cut-out outline.
```

### 提示词 D：纠偏重试（不合格时，加在原提示词前面）

```
[CRITICAL CORRECTION] The previous attempt failed strict-front verification: {具体问题，例如 "body rotated about 25 degrees to camera-right, three-quarter hero angle"}.
You MUST regenerate with the body axis DEAD FRONT. NO three-quarter angle. NO rotation. Both sides of the subject at EQUAL width. Both feet, legs and arms at EQUAL angle. Zero rotation in the horizontal plane; the subject's long axis is parallel to the image plane.

{原来的完整提示词}
```

侧面或背面不合格时，把 "strict-front" 和 "DEAD FRONT" 换成 "strict profile, exactly 90 degrees" 或 "strict back, exactly 180 degrees"。

### 提示词 E：侧面 / 背面（附：正面设定图 + 该部件的正面图）

```
Reference the attached strict-front A-pose character sheet and the front-facing {PART_NAME} image. Render the same {PART_NAME} in {VIEW}. Strict orthographic, NO three-quarter angle, NO tilt, NO perspective. A-pose held (arms still about 45 degrees, legs still shoulder-width). White background (#FFFFFF), neutral flat lighting. Same character, proportions and materials. Clean cuts at the same landmarks as the front image.

Avoid: three-quarter view, 45-degree angle, rotated showcase, perspective distortion, different pose, broken A-pose, different materials or colors, environment, shadow, dramatic lighting.
```

`{VIEW}` 填：
- 侧面：`STRICT PROFILE view — rotated exactly 90 degrees so the camera sees the character's left side`
- 背面：`STRICT BACK view — rotated exactly 180 degrees so the camera sees the back dead-on`
- 头部侧面另加：`nose pointing to the camera-right edge of the frame, neutral expression, eye open`
- 头部背面另加：`show the hair from behind in full, including ponytails, braids and hair accessories`
- 头发侧面或背面另加：`hair only, no head, soft alpha edges, show the full back silhouette`

## 清单文件格式（每个部件一条）

```json
{
  "part": "hat_front",
  "category": "accessory",
  "reference_images": ["01_正面设定图/front_apose.png"],
  "attempts": [
    { "verdict": "不合格", "reason": "向镜头右侧转了约 25°，3/4 展示角度", "file": "02_部件/hat_front_try1.png" },
    { "verdict": "通过", "reason": "严格正面", "file": "02_部件/hat_front.png" }
  ],
  "final": "02_部件/hat_front.png",
  "status": "检查通过",
  "user_approved": false
}
```

`status` 只用"已出图 / 检查通过 / 带警告采用 / 不合格待决定"；`user_approved` 只有用户明确认可后才改成 `true`。

## 例子

一个三只脚、背着望远镜的机器人：从认可的正面图拆出机身、望远镜、三只脚（一张图）。验收标准是形状、姿势、光照都和正面图一致，脚一只不少，没有出现透视偏转。
