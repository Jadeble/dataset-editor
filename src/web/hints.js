// 问号始终在标签之外，避免点说明时触发勾选、计算或取消预览。章节号与图文步骤一一对应。
'use strict';
const Hints=(()=>{
  // 标题、简短说明、教程章节、步骤（从 1 开始）
  const info={
    batch:['批量导入动作','选一次总目录，工具会查找 CSV、分组并分配角色。可以预览后只导入勾选的几组。遇到同一动作缺人，先核对文件名和子目录。','import'],
    append:['追加到场景','给已有场景补一组动作。选一个 CSV 后可以补齐同组角色。请先看分配结果，避免把不同模型的动作放在同一台机器人上。','add'],
    model:['选择机器人模型','URDF 定义关节顺序和模型外形。列数相同的两个模型也可能关节顺序不同。按数据来源分别选模型，导入后先看一小段。','import',4],
    regroup:['调整分组','动作组决定和哪些文件一起播放，角色决定属于哪台机器人。只更改本次识别结果，磁盘文件不会改名。','add',3],
    open:['打开场景','打开后在原场景里继续编辑。希望保留一份原样的场景练习时，用「场景 → 导入场景」创建独立副本。','manage'],
    robot:['单独导入机器人','新建一台有独立编号的机器人。可以复用同一模型。只想给已有角色加动作时，在它的编辑页点「＋ 导入」。','manage',3],
    one:['添加数据集','把动作交给当前这台机器人。多人动作建议用批量导入，先检查每台分到了哪些文件。','manage',2],
    manage:['管理机器人与模型','模型是身体结构，机器人是角色，数据集是这个角色的一条动作。删除机器人会一起移走它的全部动作。','manage',4],
    windows:['逐项平滑','分别设置每个手动关键点前、后影响多少帧。「套用」使用精调页的默认窗口。「清零」只去掉这一项的过渡，保留填入的值。','joint',4],
    compare:['对比检查','箭头左边是本次预览之前，右边是预览结果。数字按检查范围内的问题段数统计。点问题帧回看，尤其要检查新出现的异常。','preview',3],
    draft:['恢复草稿','恢复会把上次未保存的修改放回工作层。要写入修改文件，还需全部保存。Esc 会归档草稿，丢弃会删除这份草稿。','save',2],
    export:['导出离线对比','只导出当前动作组的模型、原始动作和已保存的修改。在浏览器中可以离线回放。要包含新改动，请先应用并保存。','save',5],
    exported:['回放导出结果','打开 HTML 可查看原始与修改的差异。核对角色和修改帧数，再跳到改动最大的几帧检查。继续编辑请使用原场景。','save',6],
    group:['动作组','同一段动作里一起播放的角色。切换组可以换片段，灰色的空闲角色在该组没有数据。按 [ 或 ] 切换。','timeline'],
    layers:['原始层与修改层','半透明是导入时的原始数据，实心是当前结果，预览时显示候选效果。按 1、2 分别开关。跟随会让镜头随角色移动，检查滑步时可关闭。','timeline',2],
    capsules:['胶囊','用一组简化的圆头柱体估算部位交叉。它与模型外形有差异，适合找可疑帧。判断实际接触时关掉胶囊，转两个角度看实心模型。','check',3],
    threshold:['穿入深度阈值','交叉列表与 X 跳帧只统计超过此值的胶囊重叠。调大可滤掉轻微接触，不会改变姿态或对位深度。','check',3],
    range:['入、出与选段','I 记起点，O 记终点，也可在下方按 Shift 拖选。两端都包含在内。放大选段只缩放时间轴，L 切换只播选段。工具里还要核对作用范围。','timeline',3],
    history:['修改帧与未保存编辑','修改帧与导入原始数据比较，包含已保存修改。未保存编辑是本次待写入的操作。保存记录可追溯此前的改动和备注。','save'],
    discard:['放弃本条','仅将本条数据集退回最近保存的状态。同一操作修改的其他角色仍保留改动。想撤回整个操作，用 Ctrl+Z。','save'],
    joint:['根和关节','根位置是整机在世界中的坐标，单位 cm。根旋转相对原始姿态，三轴共用一个窗口。关节用度表示。pitch、roll、yaw 常指俯仰、横滚、偏航，具体轴以模型为准。↺ 复位到导入原值。','joint'],
    smooth:['平滑窗口','把当前关键帧的改变量向前、向后渐变。自动套用只影响新建的点。要在同一帧给肩和脚踝不同窗口，点「逐项平滑」。','joint',4],
    uniform:['三种批量平滑','统一平滑本帧会覆盖这一帧各项的独立窗口。取消本帧平滑把窗口清零，保留改值。平滑全部未平滑给本条数据中窗口均为 0 且未与邻点插值的突变点补窗口。','joint',3],
    curve:['看改变量','勾选后显示当前值减去导入原值，零线表示没有差异。取消勾选看两条实际曲线。浅色区域是当前关键帧的过渡窗口。','curve'],
    point:['当前关键帧','前、后只改该点的平滑窗口。灰色表示这一帧在此通道没有手动关键帧，可能只是过渡帧。删除此点会重新计算相邻过渡。','curve',2],
    preview:['预览和应用','按住比较的是本次试算前的工作层。循环回看修改段，对比检查会列出新增和减少的问题。Enter 应用后仍可撤销，Ctrl+S 才写入修改文件。','preview'],
    rule:['分组','决定哪些 CSV 同时播放。自动识别会尝试从文件名拆出动作名和角色。预览里点组名核对文件，识别错了可单独修改。','import',2],
    allocation:['机器人分配','每组复用 A、B、C 可以少建机器人，A 在不同组的角色可能不同。固定机器人适合同名角色需要跨组保持一致的情况。点角色可调换。','import',2],
    separate:['按目录分开','当不同子目录下有同名动作时，给组名加目录以分开处理。同一动作的角色散落在不同目录时请先关掉。','import',2],
    fresh:['全部新建','勾选会新建机器人承接这次导入。不勾时优先复用列数匹配的已有机器人。提交前检查模型和角色分配。','add',2],
    selection:['筛选与导入','本次只导入当前筛选结果中勾选的动作组。展开组可以逐条核对文件。提交前确认底部的组数、文件数和提示。','import',3],
    path:['轨迹','显示所选部位随时间走过的路径。橙线是当前帧之前，青线是之后。只控制显示，不改变动作。','limb'],
    movePart:['拖动部位','整体移动根位置。手脚移动时由工具计算相关关节。数值为相对当前工作层的增量，用 cm 输入。按住 Shift 拖动能微调。','move'],
    plane:['拖动平面与 XYZ','拖圆点时，随画面沿屏幕移动，地面 XY 保持高度不变。彩色轴可单独拖。X、Y 是世界水平轴，Z 是高度，正值向上。','move',2],
    turn:['转向','角度绕世界竖直轴旋转。原地转身只改每帧朝向。整条轨迹绕当前点还会改变路径，注意检查两端和支撑脚。','move',2],
    ik:['逆解','给出手脚的新位置，工具反推关节角。保持朝向会尽量保留手掌或脚面的方向。若仍够不到，可以取消勾选、减小位移或先挪动整体。','limb',2],
    trajectory:['选段轨迹','整段平移保留原有路径形状。固定把选段内每帧的手脚拉向同一点。只传播关节改变量会在各帧增减相同角度，落点可能不同。','limb',3],
    travel:['移动保护','优先换步时移位会把水平移动尽量放在换步或腾空时。稳住支撑脚会调整腿部以减少脚滑。站定时硬挪身体可能够不到，应把过渡延长到换步处。','move',2],
    sync:['同步修改','只处理勾选的角色，当前角色始终包含。贴地为每个角色单独测量，改时则共用帧号。一次应用可以一起撤销。','floor',2],
    scope:['作用范围','当前帧只在此帧完全施加，选段对起止帧之间生效，整条动作覆盖当前数据集。框选后再核对这里，只有选段模式使用该区间。','timeline',3],
    fade:['过渡帧数','在当前帧或选段的两侧逐渐接回原动作，前后可以不同。前 10 后 20 表示向前 10 帧、向后 20 帧，遇到片头片尾会截短。大幅移动要给更长过渡。','move',2],
    active:['主动部位','当前编辑的角色用哪只手或脚接触对方。想让 C 的右脚碰到 A，就先在顶栏选 C，再选右脚。','pair'],
    target:['目标与点选','先选另一名角色，再选身体表面。预设点不合适就点「点选」，在目标角色的实心模型上点一下。选中的点随该部位移动。','point'],
    depth:['穿入深度','沿目标表面的垂直方向计算。0 表示相切，正数向内，负数留空。「半个脚」取当前脚模型长度的一半。交叉面板使用另一套胶囊估算。','pair',2],
    share:['水平对位','决定谁通过改变站位来消除水平距离。移动目标方会保留主动方的水平站位。双方各一半分担位移。不动根位置时只能靠关节去够。','pair',2],
    reach:['手脚调整','优先调高度适合维持原动作方向。尽量够到目标会更多地调整主动方的关节。保留原姿态跳过主动手脚的这一步求解。','pair',2],
    when:['目标时机','勾选后，把目标角色已有的离地动作移到接触之后。填的是延迟帧数。例如 f507 接触，填 9，A 预计在 f516 离地。关掉则保留原时机。','pair',3],
    takefrom:['原离地帧','目标角色原来开始腾空的帧号。留空由预览自动寻找。点「自动识别」会在当前帧前后 60 帧内查找，找错跳跃时可逐帧确认后手填。','pair',3],
    posture:['姿态保护','腰部转向来向会调整目标角色的腰，让选定表面朝向接近的手脚。双方避让尝试让无关手臂错开。若要保留有意接触，请关闭相应选项。','pair',4],
    support:['脚底支撑','贴地校准双方高度。抑制滑步在贴地后稳定支撑脚。换步时移位优先在迈步或腾空时调整水平站位。勾选接触后离地会联动部分选项，请复核。','pair',4],
    offset:['局部偏移','相对目标连杆的局部 Y、Z 轴移动触点，单位为 cm。连杆会随姿态转动，方向可能与世界坐标不同。先少量试调，观察目标圆点。','point',3],
    limbFade:['肢体过渡','决定对位时主动手脚的关节改动在接触前后用多少帧接回原动作。这样身体可以慢慢移位，抬手或伸脚只持续较短时间。','pair',4],
    error:['目标偏差','预览落点与指定目标位置的距离，已考虑穿入深度。即便接近 0，也要核对朝向、支撑脚和接触前后的连续性。','pair',5],
    normal:['法线穿入与间距','沿目标表面向外的垂直方向测量。穿入代表进入表面，间距代表尚未碰到。若有横向偏差，还需转动镜头确认。','pair',5],
    floorMode:['贴地处理方式','跟随支撑会根据模型最低点逐帧平滑修正高度，尽量保留腾空。整段等量移动按区间的低位估计高度。以当前帧为准则用这一帧校准整段。','floor',2],
    height:['离地间隙','希望贴地时最低点离地面的距离，0.1 cm 即 1 mm。贴地考虑全身网格，锁脚只看选中的脚。负值会允许穿地。','floor',2],
    foot:['脚部','选正在承重的脚。左右按机器人自身区分。双脚适合两边都有支撑的区间，避免把正在抬起的脚固定住。','pin'],
    lock:['锁定方式','自动只处理识别到的支撑段，允许转脚。固定当前着地点以当前帧为锚。踩平约束整脚，踮脚选前脚掌，脚尖抬起时选脚跟。手动固定要先框选。','pin',4],
    rootfit:['允许身体配合移动','默认只调腿部。若脚底仍漂移或高度误差大，勾选后允许身体位置一起补偿。身体一动，手和对方的接触点也要重新核对。','pin',2],
    from:['原姿态帧','想移动的动作原本在哪一帧发生。停在该帧点「用当前帧」，或点「找离地」查找当前角色附近的一次起跳。','time'],
    to:['移到','希望原姿态出现的绝对帧号。比原帧大就是推迟，小就是提前。只改变这段的播放时机，总帧数保持不变。','time',2],
    speed:['变速范围','自动留过渡会在新旧时刻两侧预留空间。手动用时间轴选段时，起止帧要包住新旧时刻、保速段和两边的过渡。倍率越接近 1 越自然。','time',2],
    keep:['原速保留','在原姿态前后各保留多少帧的原节奏，整段一起移到新时刻。附近触地或接触不想被拉长时使用。空间不够就缩短保速段。','time',2],
    reference:['参考场景','从其他场景或当前场景借一个姿态。先选参考场景，再按机器人和文件名选数据集。预览写在当前角色这一侧，参考文件保持原样。','pose'],
    source:['参考数据集','核对动作组和角色，A、B 等编号只在各自场景内有意义。借用的关节需要在参考模型中能对应上。','pose'],
    version:['版本','原始是导入时的值，已保存取磁盘上最近一次结果，备份是历史文件。当前工作层还包含未保存改动。按需要选择可用版本。','pose',2],
    sample:['参考帧','参考文件中要借的帧，和当前编辑帧可以不同。借 f538 给 f507 时，时间轴停在 507，这里填 538。','pose',2],
    keys:['部位选择','上半身保留腿和根的位置、朝向。全部关节不含根。完整动作连站位也会改变。只需一个坐标或关节时，可下拉到单项。','pose',3],
    mix:['混合比例与跟随','100% 使用参考值，50% 取两边的中间姿态。勾选跟随时，前后帧也按相对时间读取参考动作。关掉只借这一个姿态。','pose',3],
    filterKeys:['处理部位','只选确实抖动的关节或根坐标，其他通道保持原样。从动作检查的异常行进入时会预选对应通道。','filter'],
    radius:['滤波半径','每一帧向前、向后各参考多少帧。半径 3 最多看 7 帧，越大越平缓，也越可能削弱快速动作。建议先试 1–3 帧。','filter',2],
    strength:['去抖强度','原动作与平滑结果的混合比例。100% 全用平滑结果，降低比例可保留动作力度。若接触点偏移，先缩小范围或半径。','filter',2],
    arm:['调整手臂','只改变当前角色所选手臂的关节。对面角色、根位置和腿保持原样。想保留一只手的接触时只选另一只。','avoid',2],
    avoid:['避开对象','只对指定角色或同组其他所有角色做手臂避让。当前角色自己的手臂碰到自己时，用拖动或关节精调。','avoid',2],
    gap:['额外间距','在胶囊刚好分开的基础上，再尝试留多少空隙。先用 0–1 cm，留得越大手臂改动通常越大。最大穿入为 0 时仍应看实际外形。','avoid',2],
    displacement:['最大根位移','相邻两帧中根位置移动最远的一次，单位 cm/帧。位置突变筛查比较的是两次位移之差，匀速快跑也可能有较大的单帧位移。','check'],
    change:['最大关节变化','相邻两帧中关节角变化的最大值。角度突变看连续两次角度增量相差多少，用来找突然折返或尖峰。','check'],
    lowest:['最低点','当前角色全片所有可测网格中最低的位置。负值表示低于地面，倒地时最低的可能是背、手或膝。','check'],
    slip:['支撑期平均滑动','估算脚接近地面时同一个鞋底点的水平移动量。它是平均值，局部滑脚还要看时间轴和疑似滑步列表。','check',2]
  };
  const actions={
    move:'拖动圆点或输入位移，可以移动整个角色，也能单独移手脚。勾选移动保护可以减少站定时的滑步。',
    pair:'指定谁的手脚在当前帧碰到另一人的哪个部位。可以分配两人的位移，也能把目标方已有的起跳移到接触后。',
    floor:'上下调整整机高度，让贴近地面的身体部位落在地面上。倒地时也会考虑手、背和膝盖。可同时处理多条动作。',
    pin:'站着时鞋底在地面上滑动，用它固定支撑点。先选脚和站稳的区间，抬脚换步时要让脚能动。',
    time:'把一个已有姿态提前或推迟到指定帧，前后通过变速接回原动作。整条动作的帧数保持不变。',
    pose:'从同一段动作或另一个场景借姿态。可以只借上半身，保留当前腿部和站位，也能调整借入比例。',
    filter:'用相邻帧削弱局部抖动。圈出问题段，只选要处理的关节或坐标。手动改值的前后过渡可以去「关节精调」里设。',
    avoid:'让选中的手臂绕开另一人的身体，保持站位和腿不变。先确认这处重叠是多余的。'
  };
  for (const c of GuideBook.chapters) {
    if (c.goal) info['tool-'+c.id]=[c.title,actions[c.id],c.id];
  }
  const topics=Object.values(info).map(([label,,id,step=1])=>({label,id,step}));
  let tip,anchor;
  function hide() {
    if (!anchor) return;
    anchor.removeAttribute('aria-describedby');
    tip.hidden=true; anchor=null;
  }
  function show(b) {
    if (anchor===b) return;
    hide();
    const [title,text]=info[b.dataset.hint];
    anchor=b;
    const heading=document.createElement('strong'),more=document.createElement('small');
    heading.textContent=title;
    more.textContent='点击问号查看图文步骤';
    tip.replaceChildren(heading,document.createTextNode(text),more);
    tip.hidden=false;
    b.setAttribute('aria-describedby',tip.id);
    const r=b.getBoundingClientRect(), w=tip.offsetWidth, h=tip.offsetHeight, pad=10;
    const x=r.left>w+2*pad?r.left-w-pad:r.right+w+2*pad<innerWidth?r.right+pad:
      Math.min(innerWidth-w-pad,Math.max(pad,r.left-w/2));
    const y=x<=r.right && x+w>=r.left?(r.top>h+2*pad?r.top-h-pad:r.bottom+pad):r.top-h*.35;
    tip.style.left=x+'px';
    tip.style.top=Math.min(innerHeight-h-pad,Math.max(pad,y))+'px';
  }
  function add(host,key,after=false,chapter,step) {
    if (!host) return;
    const [title,,id,n=1]=info[key], b=document.createElement('button');
    b.className='hint-button'; b.type='button'; b.dataset.hint=key; b.textContent='?';
    b.setAttribute('aria-label',title+' · 查看说明'); b.setAttribute('aria-haspopup','dialog');
    b.dataset.hintLesson=chapter||id; b.dataset.hintStep=step||n;
    b.onpointerenter=()=>show(b);
    b.onfocus=()=>{ if (b.matches(':focus-visible')) show(b); };
    b.onpointerleave=b.onblur=()=>{ if(anchor===b) hide(); };
    b.onpointerdown=e=>e.stopPropagation();
    b.onkeydown=e=>{if (e.code==='Enter'||e.code==='Space') e.stopPropagation();};
    b.onclick=e=>{
      e.preventDefault(); e.stopPropagation(); hide();
      Guide.open(b.dataset.hintLesson,Number(b.dataset.hintStep)-1);
    };
    if (after) host.after(b); else host.append(b);
    return b;
  }
  const after=(host,key)=>add(host,key,true);
  const fields={
    move:{part:'movePart',plane:'plane',yaw:'turn',orient:'ik',trajectory:'trajectory',travel:'travel'},
    pair:{part:'active',target:'target',depth:'depth',share:'share',limb:'reach',takeoff:'when',takefrom:'takefrom',
      align:'posture',floor:'support',lateral:'offset',limbpre:'limbFade'},
    floor:{mode:'floorMode',height:'height'},pin:{foot:'foot',kind:'lock',height:'height',rootfit:'rootfit'},
    time:{from:'from',to:'to',mode:'speed',lead:'keep'},
    pose:{scene:'reference',source:'source',version:'version',sample:'sample',keys:'keys',strength:'mix'},
    filter:{keys:'filterKeys',radius:'radius',strength:'strength'},avoid:{arm:'arm',target:'avoid',gap:'gap'}
  };
  function tool(host,name) {
    for(const [field,key] of Object.entries({...fields[name],group:'sync',scope:'scope',pre:'fade'})) {
      const row=host.querySelector('#tool-'+field)?.closest('.field');
      if (!row) continue;
      const jump=field==='pre'||field==='scope'||field==='group'||key==='height';
      const step={move:2,pair:4,floor:2,pin:2,time:2,pose:3,filter:2,avoid:2}[name];
      add(row.firstElementChild,key,false,jump?name:null,jump?step:null);
    }
    after(host.querySelector('#tool-path')?.parentElement,'path');
  }
  function stats(host,name) {
    const keys=name==='pair'?['error','normal']:['displacement','change','lowest','slip'];
    host.querySelectorAll('.stats>div').forEach((cell,i)=>{
      const value=cell.querySelector('strong');
      add(cell,keys[i]);cell.append(value);
    });
  }
  function importer(host) {
    for (const [id,key] of Object.entries({rule:'rule',mode:'allocation',separate:'separate',fresh:'fresh'}))
      after(host.querySelector('#bi-'+id)?.parentElement,key);
    after(host.querySelector('#bi-status'),'selection');
  }
  function bind() {
    tip=document.createElement('div');tip.id='hint-popover';tip.setAttribute('role','tooltip');
    tip.hidden=true; document.body.append(tip);
    const label=id=>$(id).closest('label');
    add($('grp'),'group');
    after(label('show-mod'),'layers');after(label('show-caps'),'capsules');
    add($('cross-body').querySelector('.small'),'threshold');
    add($('range-controls'),'range');
    after($('records-fold'),'history');
    after($('btn-discard'),'discard');
    after($('sm-items'),'smooth');after($('sm-all'),'uniform');
    after(label('curve-diff'),'curve');after($('curve-drop'),'point');
    after($('preview-check'),'preview');
    addEventListener('resize',hide); addEventListener('blur',hide);
    document.addEventListener('scroll',hide,true);
    document.addEventListener('pointerdown',e=>{if(e.target!==anchor) hide();},true);
    document.addEventListener('keydown',hide,true);
  }
  return {bind,add,tool,importer,stats,hide,topics};
})();
