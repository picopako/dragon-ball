/** 台词与目标清单，集中放置便于修改。 */
export type NpcId = 'korin' | 'upa' | 'kami';

export const NPC_NAMES: Record<NpcId, string> = { korin: '卡林仙人', upa: '乌帕', kami: '天神' };

export const DIALOGUE: Record<NpcId, string[]> = {
  korin: [
    '哟，稀客呀！能爬到……哦，你是骑筋斗云上来的？真会偷懒。',
    '老夫在这塔上住了八百多年，当年小悟空可是徒手爬上来的。',
    '桌上有仙豆，一颗能顶十天。别多拿，今年收成不太好。',
    '头顶那根红棒子就是如意棒，一直通到天神殿。替我向天神问个好！',
  ],
  upa: ['悟空哥哥，一路小心！', '卡林塔一直通到云上面，卡林大人就住在塔顶。'],
  kami: [
    '欢迎来到天神殿。能乘上筋斗云的，必是心地纯净之人。',
    '东侧那座白色圆顶，是「精神与时间的房子」。里面一年，外界不过一天。',
    '正殿与两座配殿都开着门，随意走走。想俯瞰全景，就把筋斗云叫来吧。',
  ],
};

export const KORIN_HAIL = '喵哈哈——是悟空啊！上去之后替老夫问个好！';

export const OBJECTIVES = [
  ['arrive', '乘筋斗云登上天神殿'],
  ['kami', '与天神交谈'],
  ['chamber', '走进「精神与时间的房子」'],
  ['overlook', '召唤筋斗云，从高空俯瞰神殿'],
  ['dive', '穿过云海，下潜到卡林塔'],
  ['korin', '和卡林仙人打招呼'],
] as const;
export type ObjectiveId = (typeof OBJECTIVES)[number][0];
