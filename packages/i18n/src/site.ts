import { locales, type Locale } from "./index"

export function copy(locale: Locale) {
  const index = locales.indexOf(locale)
  const t = (...translations: [string, string, string, string]) => translations[index]
  return {
    skip: t("Skip to content", "본문으로 건너뛰기", "本文へスキップ", "跳到正文"),
    menu: t("Menu", "메뉴", "メニュー", "菜单"),
    language: t("Language", "언어", "言語", "语言"),
    theme: t("Toggle light and dark mode", "라이트·다크 모드 전환", "明暗を切り替える", "切换明暗模式"),
    features: t("Features", "기능", "機能", "功能"),
    docs: t("Docs", "문서", "ドキュメント", "文档"),
    groups: [
      t("First steps", "시작하기", "はじめに", "入门"),
      t("Using Magi", "Magi 사용하기", "Magi を使う", "使用 Magi"),
      t("Setup & support", "환경 설정 및 지원", "設定とサポート", "配置和支持"),
    ],
    onPage: t("On this page", "이 페이지에서", "このページの内容", "本页目录"),
    docsSearch: t("Search documentation", "문서 검색", "ドキュメントを検索", "搜索文档"),
    docsEmpty: t(
      "No matches. Try another keyword.",
      "검색 결과가 없어요. 다른 단어로 찾아보세요.",
      "別のキーワードで検索してください。",
      "没有结果，请尝试其他关键词。",
    ),
    edit: t("Edit on GitHub", "GitHub에서 수정", "GitHub で編集", "在 GitHub 上编辑"),
    previous: t("Previous", "이전", "前へ", "上一篇"),
    next: t("Next", "다음", "次へ", "下一篇"),
    codeCopy: t("Copy code", "코드 복사", "コードをコピー", "复制代码"),
    promptCopy: t("Copy prompt", "요청문 복사", "依頼文をコピー", "复制提示词"),
    copied: t("Copied", "복사됨", "コピーしました", "已复制"),
    copyError: t(
      "Select the text and copy it manually.",
      "텍스트를 선택해 직접 복사하세요.",
      "テキストを選択してコピーしてください。",
      "请选中文本并手动复制。",
    ),
    close: t("Close", "닫기", "閉じる", "关闭"),
    faq: t("FAQ", "자주 묻는 질문", "よくある質問", "常见问题"),
    download: t("Download", "다운로드", "ダウンロード", "下载"),
    downloadFor: (os: string) =>
      os
        ? t(`Download for ${os}`, `${os}용 다운로드`, `${os} 版を入手`, `下载 ${os} 版`)
        : t("Download Magi", "Magi 다운로드", "Magi を入手", "下载 Magi"),
    open: t("Open web app", "웹 앱 열기", "ウェブ版を開く", "打开网页版"),
    first: t("Different minds.", "AI를 바꿔도,", "AI を替えても、", "切换模型，"),
    second: t("One conversation.", "대화는 이어집니다.", "会話はつづく。", "对话依旧。"),
    intro: t(
      "Switch between AI models in the same chat.",
      "한 대화에서 여러 AI 모델을 자유롭게 오가세요.",
      "ひとつの会話で AI モデルを自由に切り替え。",
      "在同一个对话中自由切换 AI 模型。",
    ),
    intro2: t(
      "Run Magi locally or in the cloud. Open source.",
      "내 컴퓨터와 클라우드에서 쓰는 오픈소스 채팅 앱, Magi.",
      "オープンソースの Magi をローカルでもクラウドでも。",
      "Magi 开源，可在本地或云端运行。",
    ),
    demo: t("Interactive demo", "대화 데모", "体験デモ", "互动演示"),
    demoHint: t(
      "Choose a model and send the next message to try a sample conversation.",
      "모델을 고르고 다음 메시지를 보내 예시 대화를 이어 보세요.",
      "モデルを選んで次のメッセージを送り、会話を体験しましょう。",
      "选择模型，发送下一条消息来体验示例对话。",
    ),
    newChat: t("New chat", "새 채팅", "新しいチャット", "新聊天"),
    search: t("Search chats", "채팅 검색", "チャットを検索", "搜索聊天"),
    noResults: t("No chats found", "검색 결과가 없어요", "該当する会話はありません", "没有找到对话"),
    recent: t("Recent", "최근 대화", "最近の会話", "最近"),
    sidebar: t("Toggle sidebar", "사이드바 전환", "サイドバーを切り替える", "切换侧边栏"),
    replay: t("Restart demo", "데모 다시 보기", "最初から見る", "重新演示"),
    send: t("Send with", "메시지 보내기:", "送信するモデル：", "使用以下模型发送："),
    model: t("Choose a model", "모델 선택", "モデルを選択", "选择模型"),
    review: t("Review with MAGI", "MAGI로 검토", "MAGI でレビュー", "使用 MAGI 评审"),
    chats: [
      {
        title: t("Kyoto in autumn", "교토의 가을", "秋の京都", "京都之秋"),
        review: [
          [
            "Melchior",
            t(
              "Check the bus timetable before setting out for Takao.",
              "다카오로 출발하기 전에 버스 시간표를 확인하세요.",
              "高雄へ出発する前にバスの時刻表を確認しましょう。",
              "去高雄前，请先查询公交时刻表。",
            ),
          ],
          [
            "Balthasar",
            t(
              "One area per day leaves room for the quiet breaks you asked for.",
              "하루 한 지역이라 원하신 대로 한적하게 쉴 여유가 있어요.",
              "1日1エリアなら、希望どおりのんびり休憩できます。",
              "每天只逛一个区域，符合你想安静休息的需求。",
            ),
          ],
          [
            "Casper",
            t(
              "If the river path is crowded, try a side street in Takao instead.",
              "강변이 붐비면 다카오의 골목길도 걸어 보세요.",
              "川沿いが混んでいたら、高雄の路地も歩いてみてください。",
              "如果河边人多，可以改走高雄的小巷。",
            ),
          ],
        ],
        turns: [
          [
            t(
              "Plan a quiet 3-day trip to Kyoto in autumn.",
              "가을 교토에서 한적하게 보낼 3일 일정을 짜 줘.",
              "秋の京都で静かに過ごす3日間の旅を提案して。",
              "帮我安排一次安静的京都秋日三日游。",
            ),
            t(
              "I’d spend a day in each of three neighborhoods, with plenty of time to wander.",
              "하루에 한 지역씩, 천천히 걸어 볼 여유를 남겨 두세요.",
              "毎日ひとつのエリアに絞って、ゆっくり散策しましょう。",
              "每天只逛一个区域，留出时间慢慢散步。",
            ),
            t(
              "Day 1 · Walk the Philosopher’s Path at sunrise.",
              "1일차 · 해 뜰 무렵 철학의 길 걷기",
              "1日目 · 日の出の頃に哲学の道を散歩。",
              "第一天 · 日出时漫步哲学之道。",
            ),
            t(
              "Day 2 · Explore the moss gardens of Ōhara.",
              "2일차 · 오하라의 이끼 정원 둘러보기",
              "2日目 · 大原の苔庭を巡る。",
              "第二天 · 探访大原的苔藓庭园。",
            ),
            t(
              "Day 3 · Follow the river north through Takao.",
              "3일차 · 다카오에서 강을 따라 북쪽으로 산책하기",
              "3日目 · 高雄の川沿いを北へ歩く。",
              "第三天 · 沿着高雄的河流向北走。",
            ),
          ],
          [
            t(
              "What if it rains on the second day?",
              "둘째 날 비가 오면 어떻게 할까?",
              "2日目が雨ならどうする？",
              "第二天下雨怎么办？",
            ),
            t(
              "Keep Ōhara on the itinerary. At Sanzen-in, watch the rain fall on the moss from the covered veranda, then stop for a warm bowl of soba.",
              "오하라 일정은 그대로 두세요. 산젠인 처마 아래에서 이끼 위로 내리는 비를 보고 따뜻한 소바로 점심을 드세요.",
              "大原のままで。三千院の縁側で苔に降る雨を眺めてから、温かいおそばでひと休みしましょう。",
              "保留大原行程。在三千院的廊下看雨滴落在青苔上，再去吃碗热荞麦面。",
            ),
          ],
          [
            t(
              "Turn the whole trip into a haiku.",
              "여행 전체를 하이쿠로 써 줘.",
              "この旅を俳句にして。",
              "用一首俳句写下这次旅行。",
            ),
            t(
              "Dawn on a still path\nRain threads the green velvet moss\nRed leaves drift downstream",
              "새벽 오솔길\n이끼에 스민 빗물\n강물에 단풍",
              "朝の道\n苔に雨降り\n紅葉散る",
              "晨光映小径\n细雨默默润青苔\n红叶逐水流",
            ),
          ],
        ],
      },
      {
        title: t("The science of sleep", "수면의 과학", "睡眠の科学", "睡眠科学"),
        turns: [
          [
            t(
              "Why does morning light help me sleep?",
              "아침 햇빛이 왜 수면에 도움이 돼?",
              "朝の光が睡眠にいいのはなぜ？",
              "为什么晨光有助于睡眠？",
            ),
            t(
              "Light reaching your eyes signals daytime to your body clock. That helps it time the rise in melatonin later in the evening.",
              "눈에 들어온 빛이 생체 시계에 낮이 시작됐다고 알려 줘요. 저녁에 멜라토닌 분비가 늘어나는 시점을 조절하는 데 도움이 됩니다.",
              "目に入る光が体内時計に朝を知らせ、夜にメラトニンの分泌が増えるタイミングを整えます。",
              "光线通过眼睛告诉生物钟白天已经到来，帮助身体调节夜间褪黑素分泌的时间。",
            ),
          ],
          [
            t("Does that work on cloudy days?", "흐린 날도 그래?", "曇りの日も？", "阴天也有效吗？"),
            t(
              "Yes. Even under clouds, daylight outdoors is usually brighter than indoor lighting.",
              "네. 흐린 날에도 바깥의 자연광은 대개 실내조명보다 밝아요.",
              "はい。曇っていても屋外の光は室内の照明より明るいことがほとんどです。",
              "是的。即使是阴天，户外的日光通常也比室内灯光亮。",
            ),
          ],
          [
            t("Suggest a simple routine.", "간단한 습관을 추천해 줘.", "簡単に続けるには？", "推荐一个简单的习惯。"),
            t(
              "Take your first cup of tea outside each morning, or walk around the block after breakfast.",
              "매일 아침 첫 차를 밖에서 마시거나 아침 식사 후에 동네를 한 바퀴 돌아보세요.",
              "毎朝お茶を外で飲んだり、朝食後に近所を散歩したりしてみましょう。",
              "每天早上到户外喝第一杯茶，或者早餐后出门散个步。",
            ),
          ],
        ],
      },
      {
        title: t("Naming a coffee shop", "카페 이름 짓기", "喫茶店の名前", "咖啡馆取名"),
        turns: [
          [
            t(
              "Name a tiny coffee shop beside a library.",
              "도서관 옆 작은 카페의 이름을 지어 줘.",
              "図書館の隣の小さな喫茶店に名前をつけて。",
              "给图书馆旁的小咖啡馆取个名字。",
            ),
            t(
              "I’d call it Margin. A little space at the edge of a page, or a quiet moment between chapters.",
              "‘여백’은 어때요? 책 가장자리의 작은 공간, 또는 챕터 사이의 조용한 시간을 뜻해요.",
              "「余白」はどうでしょう。ページの端の小さな空間、あるいは章の合間の静かなひとときです。",
              "我会叫它「留白」。书页边缘的一小块空白，也是章节之间的安静片刻。",
            ),
          ],
          [
            t("What would the sign look like?", "간판은 어떻게 만들까?", "看板はどんな感じ？", "招牌怎么设计？"),
            t(
              "Set the name in small black type on warm white enamel. Leave most of the sign empty.",
              "따뜻한 흰색 법랑 위에 작은 검은 글씨로 이름을 쓰고 나머지는 비워 두세요.",
              "温かい白のホーローに小さな黒い文字で店名を入れ、広い余白を残しましょう。",
              "在暖白色搪瓷板上用小号黑字写店名，留出大片空白。",
            ),
          ],
          [
            t("Add a line for the cups.", "컵에 넣을 문구도 써 줘.", "カップに添える一言は？", "再给杯子写一句话。"),
            t(
              "A pause between pages.",
              "한 장 넘기기 전, 한 모금.",
              "次のページの前に、ひとくち。",
              "翻页之前，先喝一口。",
            ),
          ],
        ],
      },
    ],
    featureHeading: t("A closer look at Magi", "Magi 자세히 보기", "Magi でできること", "深入了解 Magi"),
    highlights: [
      [
        t("One continuous chat", "하나로 이어지는 대화", "ひとつながりの会話", "连贯的对话"),
        t(
          "Ask Gemini to read a PDF, then ask Claude to challenge its conclusions. Messages, files and citations stay in the conversation.",
          "Gemini에게 PDF를 읽히고 Claude에게 결론을 반박해 달라고 해 보세요. 메시지와 파일, 출처는 대화에 그대로 남습니다.",
          "Gemini に PDF を読ませ、Claude に結論を検討してもらえます。メッセージ、ファイル、引用は会話に残ります。",
          "让 Gemini 阅读 PDF，再请 Claude 质疑结论。消息、文件和引用都保留在对话里。",
        ),
      ],
      [
        t("MAGI review", "MAGI 검토", "MAGI レビュー", "MAGI 评审"),
        t(
          "Invite three agents to review an answer from different perspectives. See what changed and where they still disagree.",
          "세 에이전트가 서로 다른 관점에서 답변을 검토합니다. 수정된 부분과 끝까지 의견이 갈린 부분을 확인하세요.",
          "3つのエージェントが別々の視点から回答を検討します。修正点と意見が分かれた点を確認できます。",
          "让三个智能体从不同角度评审回答，查看修改之处和仍然存在的分歧。",
        ),
      ],
      [
        t("Research with sources", "출처가 있는 리서치", "出典をたどれる調査", "有据可查的研究"),
        t(
          "Search the web, read pages and compare them with your files. Follow citations back to the original sources.",
          "웹을 검색하고 페이지를 읽어 내 파일과 비교하세요. 인용 링크를 따라 원문까지 확인할 수 있어요.",
          "ウェブを検索し、ページを読んで手元のファイルと比較。引用リンクから原文も確認できます。",
          "搜索网页，阅读并与自己的文件对照，通过引用链接查阅原文。",
        ),
      ],
      [
        t("Local by default", "내 컴퓨터에서 시작", "ローカルが基本", "本地优先"),
        t(
          "Use the desktop app without a Magi account. Local conversations stay on your computer unless you move them.",
          "Magi 계정 없이 데스크톱 앱을 쓰세요. 직접 옮기지 않는 한 로컬 대화는 내 컴퓨터에 저장됩니다.",
          "デスクトップ版は Magi アカウント不要。自分で移さない限りローカルの会話は端末に保存されます。",
          "无需 Magi 账号即可使用桌面版。除非主动迁移，本地对话会保存在电脑上。",
        ),
      ],
      [
        t("Your model accounts", "내 모델 계정", "自分のモデルアカウント", "自己的模型账号"),
        t(
          "Connect your own provider accounts or API keys. Manage usage and billing directly with each provider.",
          "제공업체 계정이나 API 키를 연결하세요. 사용량과 요금은 각 제공업체에서 직접 관리합니다.",
          "お使いのサービスのアカウントや API キーを接続。利用量と料金は各サービスで管理できます。",
          "连接自己的服务商账号或 API 密钥，直接通过服务商管理用量和账单。",
        ),
      ],
      [
        t("Open source", "오픈소스", "オープンソース", "开源"),
        t(
          "Read the code, contribute a change or host your own Magi server. Magi is licensed under AGPL‑3.0.",
          "코드를 읽고 개선에 참여하거나 직접 Magi 서버를 운영하세요. AGPL‑3.0으로 공개합니다.",
          "コードを読み、開発に参加し、自分でサーバーを運用できます。AGPL‑3.0 で公開しています。",
          "阅读代码、参与贡献，或自行托管 Magi 服务器。采用 AGPL‑3.0 许可证。",
        ),
      ],
    ],
    questions: [
      [
        t("Is Magi free?", "Magi는 무료인가요?", "Magi は無料ですか？", "Magi 免费吗？"),
        t(
          "Magi is free and open source. You connect your own AI accounts. Model and search providers may charge for usage, including extra model calls for MAGI reviews.",
          "Magi는 무료 오픈소스입니다. 직접 연결한 AI 계정의 모델 사용료와 검색 요금은 제공업체에 따라 발생할 수 있습니다. MAGI 검토도 모델을 추가 호출합니다.",
          "Magi は無料のオープンソースです。接続した AI や検索サービスの利用料が発生する場合があります。MAGI レビューには追加のモデル呼び出しが必要です。",
          "Magi 免费且开源。请连接自己的 AI 账号。模型和搜索服务商可能收费，MAGI 评审也会额外调用模型。",
        ),
      ],
      [
        t(
          "Where does my data go?",
          "데이터는 어디에 저장되나요?",
          "データはどこに保存されますか？",
          "我的数据存在哪里？",
        ),
        t(
          "Your selected server stores chats and attachments. In local mode that’s your computer. Content sent to a remote model is still processed by its provider.",
          "대화와 첨부파일은 선택한 서버에 저장됩니다. 로컬 모드에서는 내 컴퓨터에 저장됩니다. 원격 모델에 보낸 내용은 해당 제공업체가 처리합니다.",
          "会話と添付ファイルは選択したサーバーに保存され、ローカルの場合は自分の端末に残ります。外部モデルに送った内容は提供元が処理します。",
          "对话和附件保存在所选服务器上，本地模式下则保存在电脑上。发送给远程模型的内容仍由其服务商处理。",
        ),
      ],
      [
        t(
          "Can I switch between desktop and web?",
          "데스크톱과 웹에서 대화를 이어갈 수 있나요?",
          "デスクトップとウェブで会話を共有できますか？",
          "桌面版和网页版可以共用对话吗？",
        ),
        t(
          "Yes. Connect both to the same cloud server and sign in with the same account. Local conversations are never uploaded automatically. Use export and restore to move them.",
          "같은 클라우드 서버와 계정에 연결하면 됩니다. 로컬 대화는 자동으로 업로드되지 않으니 내보내기와 복원으로 옮기세요.",
          "同じクラウドサーバーに同じアカウントでログインしてください。ローカルの会話は自動で送信されません。移行にはエクスポートと復元を使います。",
          "可以。连接同一云服务器并登录同一账号。本地对话不会自动上传，请通过导出和恢复进行迁移。",
        ),
      ],
    ],
    prerelease: t("Preview", "시험판", "プレビュー版", "预发布版"),
    notarized: t(
      "Developer ID signed and notarized by Apple.",
      "Developer ID 서명과 Apple 공증을 마쳤습니다.",
      "Developer ID で署名し、Apple の公証を取得済みです。",
      "已通过 Developer ID 签名和 Apple 公证。",
    ),
    notNotarized: t(
      "Not notarized by Apple.",
      "Apple 공증을 받지 않았습니다.",
      "Apple の公証を受けていません。",
      "未经 Apple 公证。",
    ),
    signed: t(
      "Signed with Authenticode.",
      "Authenticode 서명을 마쳤습니다.",
      "Authenticode 署名済みです。",
      "已通过 Authenticode 签名。",
    ),
    unsigned: t(
      "Unsigned installer. Windows may block installation.",
      "서명되지 않은 설치 파일입니다. Windows에서 설치를 차단할 수 있습니다.",
      "未署名のため、Windows がインストールをブロックする場合があります。",
      "安装程序未签名，Windows 可能会阻止安装。",
    ),
    release: t("Release notes", "릴리스 노트", "リリースノート", "发行说明"),
    allReleases: t("All versions", "모든 버전", "すべてのバージョン", "所有版本"),
    privacy: t("Privacy", "개인정보", "プライバシー", "隐私"),
    hosting: t("Self-hosting", "서버 설치", "セルフホスト", "自行托管"),
    source: t("Source code", "소스 코드", "ソースコード", "源代码"),
  }
}
export type Copy = ReturnType<typeof copy>
