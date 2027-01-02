"""Corrections for single routes, all made by hand.

They concern what the source gets wrong, and what would be hard to read in the
line diagrams (see ``diagrams.py``). The variants are corrected for all pages,
everything else only for the diagrams.

The ways of a route are its directions in the source: 0 for the way there and 1
for the way back. Where a table belongs to the services of a diagram, the keys
are the names of the routes, followed by the name of a variant if only that one
is meant, as in ``"592 延耕莘醫院"``.
"""

from __future__ import annotations

from collections.abc import Mapping, Set
from dataclasses import dataclass, replace
from typing import TypeVar

from variant_labels import MAIN_LABEL, NO_HOSPITAL

T = TypeVar("T")
THERE, BACK = 0, 1

# Stops that the source lists for a variant by mistake, by the name of the
# variant. Its buses stop at none of them in either direction.
WRONG_STOPS = {
    # The detour via Dadao Rd. replaces this part of Fude St.
    "33繞駛大道路": frozenset(
        {
            "捷運廣慈/奉天宮站(福德)",
            "信義行政中心(松友新村)",
            "松山商職(福德)",
        }
    ),
}

# Variants that are routes of their own, by their names in the source. They
# still share the diagram of the route with the same number.
OWN_ROUTES = frozenset({"988直"})

# Loops at the ends of some lines where the buses turn, but the source only
# contains a terminus there: the stops on the loop, and the routes or variants.
# The line diagrams show all of these stops on the way there. Stops that are
# left out here, e.g. because the buses pass them on both ways, stay on the way
# back.
LOOPS = (
    ({"捷運圓山站"}, {"42區", "247區"}),
    (
        {"松山機場"},
        {"214直", "275", "707", "902區", "906", "913", "945"},
    ),
    (
        {"捷運善導寺站", "成功中學(林森)", "立法院"},
        {"39", "39夜", "232", "265夜"},
    ),
    ({"景平路景德街口"}, {"688"}),
    (
        {"捷運劍潭站(中山)", "捷運劍潭站(北藝中心)"},
        {"308", "556", "646", "864", "紅30"},
    ),
    ({"基湖路口", "捷運西湖站"}, {"950"}),
    (
        {"南港車站", "南港行政中心(南港車站)"},
        {"589", "591", "629汐東捷運先導公車", "896", "藍21", "藍21副"},
    ),
    ({"連城中和路口", "捷運中和站", "一江新村"}, {"796"}),
    ({"板橋花市"}, {"802", "802區", "842", "845", "885", "982區"}),
    (
        {"捷運石牌站(西安)", "捷運石牌站(東華)"},
        {
            "224",
            "645",
            "645副",
            "902",
            "小36",
            "小8",
            "小8區",
            "紅12",
            "紅19",
        },
    ),
    ({"敬業三路一"}, {"72"}),
    ({"師大分部"}, {"668", "675"}),
    (
        {"榮總一", "保一總隊", "榮總"},
        {"606", "606通勤", "敦化幹線"},
    ),
    ({"榮總一"}, {"277"}),
    ({"大同之家"}, {"小39"}),
    (
        {"民族承德路口", "捷運圓山站(圓山轉運站)", "庫倫街口"},
        {"937", "937A", "937副"},
    ),
    ({"捷運市政府站"}, {"552", "藍27"}),
    ({"聯合報"}, {"270區"}),
    ({"小南門(和平院區)"}, {"206"}),
    (
        {"臺北車站(重慶)", "臺北郵局(撫臺街洋樓)"},
        {"252", "667"},
    ),
    ({"松山車站"}, {"605副"}),
    ({"市立大學附小"}, {"662"}),
    ({"捷運北門站"}, {"756"}),
    ({"美麗華", "美麗華(植福)"}, {"955"}),
    ({"新民路底", "上北投"}, {"小22"}),
    ({"捷運北投站(育仁)", "捷運北投站(北投)"}, {"市民小巴2"}),
    ({"圓山新城一", "力行新村", "圓山新城二"}, {"棕13"}),
    ({"成淵高中", "大同分局"}, {"紅31"}),
    ({"北藝大藝科中心(游泳館)"}, {"紅35區"}),
    ({"仁愛敦化路口"}, {"967副"}),
    ({"臺北市懷愛館", "青峰活動中心"}, {"懷恩專車S33"}),
    (
        {"捷運府中站(府中路)"},
        {"585", "920", "920A", "920副", "930", "930延"},
    ),
    ({"新北板橋公車站"}, {"847"}),
    ({"捷運新北產業園區站", "五工福慧路口"}, {"899"}),
    (
        {
            "行政院新莊聯合辦公大樓(中平路)",
            "中平國中",
            "新莊高中(新莊文藝中心)",
            "新莊高中一",
        },
        {"813區"},
    ),
    ({"學成路一", "龍埔國小", "三峽二站", "姑娘廟"}, {"921"}),
    (
        {"學成路一", "龍埔國小", "三峽二站", "姑娘廟", "大義路口"},
        {"922"},
    ),
    # Other services take the same way from there.
    ({"學成路一", "龍埔國小", "三峽二站"}, {"705"}),
    ({"安居公教住宅", "安忠路56巷"}, {"安坑3線"}),
    (
        {"捷運媽祖田站(太陽城社區)", "頂埔國小"},
        {"捷運頂溪站-捷運頂埔站"},
    ),
    ({"秀山國小", "秀山站"}, {"橘2"}),
    ({"保元宮", "大眾廟"}, {"橘22"}),
    ({"千歲路"}, {"藍40"}),
    ({"華克山莊", "土地公廟"}, {"藍40"}),
    ({"土城工業區", "大暖路口"}, {"藍46"}),
    ({"第二接續井", "陽明山"}, {"小8區"}),
    ({"忠義國小"}, {"221"}),
    ({"大直美堤花園二"}, {"42", "42區"}),
    ({"景美女中"}, {"棕2"}),
    ({"臺大醫院", "開南中學", "成功中學(林森)"}, {"615"}),
    ({"松山車站(松山)"}, {"232快"}),
    ({"捷運南勢角站"}, {"207"}),
    ({"振興街"}, {"216"}),
    ({"擎天崗"}, {"108"}),
    ({"耕莘醫院(民族路)"}, {"592 延耕莘醫院"}),
    ({"捷運新莊站(地政事務所)"}, {"960"}),
    ({"捷運新莊副都心站"}, {"960"}),
    ({"觀景台", "登山路40號"}, {"小7"}),
    ({"捷運台電大樓站"}, {"棕12"}),
    ({"新北高中"}, {"橘19副"}),
    ({"捷運公館站"}, {"254區"}),
)

# Circular lines that the source divides into two directions, or where the
# buses take some road twice, and the stops where they start.
CIRCLES = {
    "108": "陽明山總站",
    "懷恩專車S31": "捷運公館站",
    "懷恩專車S32": "捷運六張犁站(基隆路)",
    "懷恩專車S34": "捷運古亭站(和平)",
    "貓空右線": "貓空纜車站",
}

# Ends of a line that the source only lists for the way there, although the way
# back starts at the same stop.
SHARED_ENDS = {"F126": "長庚醫院", "綠18": "捷運萬芳醫院站"}

# Variants that are not worth showing, by their names in the source, and those
# that they only are a part of. They get the same stops.
MERGED_VARIANTS = {
    "207往內湖": "207",
    "260區往陽明山": "260區經花鐘",
    "303區平等里往衛星電臺": "303區往返衛星電臺至平等里",
    "310往板橋": "310",
    "南環幹線捷運新店站－新店站": "南環幹線調度站發車",
    "南環幹線新店站－捷運新店站": "南環幹線調度站發車",
    "市民小巴6大都會": "市民小巴6大南",
    "藍26往捷運市政府": "藍26",
}

# Variants that only differ from the ordinary one in one direction, but are to
# be shown as one: the stops of which other variant they get there.
MERGED_WAYS = {
    ("紅68去程經中鼎大樓", BACK): "紅68返程經中鼎大樓",
    ("紅68返程經中鼎大樓", THERE): "紅68去程經中鼎大樓",
    ("通勤7中研院發", THERE): "通勤7去程半",
}

# Labels of variants, by their names in the source. Trips in different
# directions with the same label belong together. If the label is the name of
# the route, it is the ordinary one.
VARIANT_LABELS = {
    "260區往陽明山": "經花鐘",
    "303區平等里往衛星電臺": "往返衛星電臺至平等里",
    "521經三總": MAIN_LABEL,
    "551不繞駛行善路不經金龍禪寺不經三總": NO_HOSPITAL,  # See BYPASSES.
    "595新民去": "新民順向",
    "595新民返": "新民反向",
    "595新春去": "新春順向",
    "595新春返": "新春反向",
    "788基隆轉運站": "788",
    "788金瓜石(黃金博物館)": "788",
    "789區基隆轉運站": "789區",
    "789區北基新城": "789區",
    "851": "正線",
    "886瑞芳": "886",
    "886和美國小": "886",
    "886繞水湳洞遊客中心瑞芳": "繞水湳洞遊客中心",
    "886繞水湳洞遊客中心和美國小": "繞水湳洞遊客中心",
    "886繞威遠廟瑞芳": "繞威遠廟",
    "903經三總": MAIN_LABEL,
    "917延活動專車(返程不停靠)": "延活動專車",
    "918返程不繞黎明與三民路": "去程繞黎明",
    "1717(捷運台大醫院站發經捷運劍潭站經小油坑服務站)": (
        "經捷運劍潭站和小油坑"
    ),
    "1717(捷運台大醫院站發經捷運劍潭站不經小油坑服務站)": "經捷運劍潭站",
    "1717(捷運台大醫院站發不經捷運劍潭站經小油坑服務站)": "經小油坑",
    "1717(捷運台大醫院站發不經捷運劍潭站不經小油坑服務站)": MAIN_LABEL,
    "1717(金山郵局發不經捷運劍潭站經小油坑服務站)": "經小油坑",
    "1717(金山郵局發不經捷運劍潭站不經小油坑服務站)": MAIN_LABEL,
    "仁愛幹線(板橋發車)": "平日",
    "仁愛幹線(板橋發車)半": "平日",
    "仁愛幹線(南港發車)": "平日",
    "仁愛幹線(南港發車)半": "平日",
    "仁愛幹線(板橋發車)假日": "假日",
    "仁愛幹線(板橋發車)半(假日)": "假日",
    "仁愛幹線(南港發車)假日": "假日",
    "北環幹線不繞駛士科路去程半": MAIN_LABEL,
    "北環幹線不繞駛士科路返程半": MAIN_LABEL,
    "北環幹線狗狗公車去程半": MAIN_LABEL,
    "南環幹線捷運新店站發車": MAIN_LABEL,
    "南環幹線調度站發車": "安康路",
    "南環幹線捷運新店站－新店站": "安康路",
    "南環幹線新店站－捷運新店站": "安康路",
    "承天路-南天母廣場": MAIN_LABEL,
    "南天母廣場-承天路": MAIN_LABEL,
    "小15區不繞菁山路99巷": MAIN_LABEL,
    "小15區預約公車": MAIN_LABEL,
    "市民小巴6大都會": MAIN_LABEL,
    "市民小巴6大南": MAIN_LABEL,
    "市民小巴8不經士林監理站": MAIN_LABEL,
    "棕21不經政大御花園": MAIN_LABEL,
    "橘3平日07:00-09:00之時段取消停靠捷運頂溪站": "不經捷運頂溪站",
    "紅5": "繞駛文化大學",
    "紅5往劍潭經文大": "繞駛文化大學",
    "紅5往陽明山經文大": "繞駛文化大學",
    "紅5往劍潭": MAIN_LABEL,
    "紅5往陽明山": MAIN_LABEL,
    "紅37繞淡水商工新市站": "繞淡水商工",
    "紅37繞淡水商工捷運淡水站": "繞淡水商工",
    "紅68去程經中鼎大樓": "經中鼎大樓",
    "紅68返程經中鼎大樓": "經中鼎大樓",
    "綠11不經公訓正門": MAIN_LABEL,
    "藍5去程不上山往MRT市府": "不上山",
    "藍20經三總": MAIN_LABEL,
    "藍26往捷運市政府": MAIN_LABEL,
    "通勤7中研院發": MAIN_LABEL,
}

# Timetables that the source lists for the wrong variant, by the name of that
# one, and the label of the variant whose buses they describe.
TIMETABLES = {"紅5": MAIN_LABEL}


@dataclass(frozen=True)
class Extra:
    """A variant that the source does not tell apart from the others.

    Attributes:
        label: Its name.
        skipped: Stops of the route that it leaves out, with the direction.
        straight: Stops after which the buses take the direct way to the next
            one, because the shape in the source is that of another variant.
    """

    label: str
    skipped: frozenset[tuple[int, str]] = frozenset()
    straight: frozenset[tuple[int, str]] = frozenset()


EXTRA_VARIANTS = {
    "260": (
        Extra(
            MAIN_LABEL,
            frozenset({(THERE, "中山樓(正門)"), (BACK, "中山樓(正門)")}),
            frozenset({(THERE, "中山樓"), (BACK, "教師中心")}),
        ),
        Extra("經中山樓"),
    ),
}


@dataclass(frozen=True)
class Bypass:
    """How the buses run that do not pass the Tri-Service General Hospital.

    Attributes:
        skipped: Stops that they leave out, with the direction.
        added: Stops where only they stop.
        hours: When the other buses pass the hospital.
    """

    skipped: frozenset[tuple[int, str]]
    added: frozenset[tuple[int, str]] = frozenset()
    hours: tuple[str, str] = ("0800", "2130")


_HOSPITAL = Bypass(frozenset({(THERE, "三總內湖站"), (BACK, "三總內湖站")}))
# Same, if they only leave Minquan East Road to get to the hospital.
_HOSPITAL_ROAD = Bypass(
    frozenset(
        (way, name)
        for way in (THERE, BACK)
        for name in ("三總內湖站", "三總內湖站(急診部)", "國防醫學中心")
    )
)

# Routes that only pass the hospital by day, usually from 08:00 to 21:30,
# although the source does not tell the other buses apart: the name of the
# ordinary variant there. The others become the variant ``NO_HOSPITAL``. The
# stops that they leave out are those of 521 and 藍20 or of 903, which have
# such a variant in the source, and for 市民小巴10 those in its remarks. The
# hours also come from the remarks; they are shown in a single way.
BYPASSES = {
    "0東": _HOSPITAL,
    "28": _HOSPITAL,
    "278": _HOSPITAL,
    "284": _HOSPITAL,
    "551不繞駛行善路不經金龍禪寺": _HOSPITAL,
    # The source lists the stops of both ways back one after the other.
    "617": Bypass(
        frozenset({(BACK, "三總內湖站"), (BACK, "國防醫學中心")}),
        frozenset({(BACK, "福華商場")}),
    ),
    "645": _HOSPITAL_ROAD,
    "645副": replace(_HOSPITAL_ROAD, hours=("0800", "1800")),
    "市民小巴10": _HOSPITAL_ROAD,
    "紅29": _HOSPITAL,
    "藍27": _HOSPITAL,
}

# Stops that the source lists in the wrong order, by route and direction.
RIGHT_ORDER = {
    ("42", BACK): ("圓山新城一", "力行新村", "圓山新城二"),
}

# Last stops of the way there that are to be shown on the way back.
STOPS_ON_WAY_BACK = {
    "278區": {"新益里"},
    "311區": {"捷運公館站", "水源市場"},
    "592 延耕莘醫院": {"捷運七張站"},
    "819": {"新店郵局", "捷運七張站"},
    "897區": {"捷運景安站"},
    "紅10區": {"小北街", "士林區農會"},
    "綠9北新國小": {"北新國小", "寶橋中興路口"},
}

# First or last stops of the way back that are to be shown on the way there.
STOPS_ON_WAY_THERE = {
    "932": {"三峽二站"},
    "小10區 不經小天空步道": {"貓空纜車站"},
}

# Routes whose way back leaves from the last stop of the way there, although
# the buses do not stop there again.
JOINED_WAYS = {"819", "小10區 不經小天空步道"}

# Services whose whole way is a single trip, although the source divides it.
WHOLE_TRIPS = frozenset({"907通勤 08:05 班次"})

# Routes whose two directions do not share anything in the diagram.
DIVIDED_WAYS = frozenset({"捷運七張站-全球工業區", "通勤16"})

XINDIAN_STATION = frozenset(
    {
        "捷運新店站(新店路)",
        "檳榔路",
        "捷運新店區公所站(北新)",
        "捷運新店站(北新路)",
    }
)

# Ends where no loop is to be drawn: the last stop of any direction.
OPEN_ENDS = {
    "28": {"明水路一", "自強隧道(大直教會)"},
    "286副": {"成福站", "成福宮"},
    "576": {"新和國小(新和街)"},
    "861 三芝": {"三芝"},
    "879 三芝": {"三芝"},
    "塗潭假日線": XINDIAN_STATION,
    "塗潭平日線": XINDIAN_STATION,
    "瑞芳-內科(基客)": {"區民廣場"},
    "瑞芳-松山車站(基客)": {"區民廣場"},
    "通勤7": {"師大綜合大樓", "臺大"},
}

# Ends where the two directions are not to be connected, either.
LOOSE_ENDS = {
    "28": {"明水路一"},
    "576": {"新和國小(新和街)"},
    "塗潭假日線": XINDIAN_STATION,
    "塗潭平日線": XINDIAN_STATION,
    "瑞芳-內科(基客)": {"區民廣場"},
    "瑞芳-松山車站(基客)": {"區民廣場"},
    "通勤7": {"師大綜合大樓", "臺大"},
}

# Circular lines, and the last stop that belongs to the way there.
TURNING_STOPS = {
    "177瑞芳觀光公車": "海濱",
    "576 主線": "中正路",
    "837副": "新天母社區",
    "吉林線 幸福小黃": "鹿窟",
    "吉林線 幸福巴士": "吉林3號橋",
    "小2": "石崁",
    "龍崗線 幸福小黃": "鹿窟",
}

# Routes that are to be read from right to left, compared to the usual way.
FLIPPED_ROUTES = frozenset({"小2"})

# Routes where both directions have many stops in the same order, because the
# buses take the same loop, but still are to be read in opposite directions.
OPPOSED_WAYS = frozenset(
    {"968", "捷運七張站-全球工業區", "綠18", "通勤16"}
)

# Variants that turn on a shorter loop than the others. They join its other
# side instead of its end.
SHORT_LOOPS = frozenset({"216 不繞駛榮總院區", "946 丙線"})

# Places behind which all branches of a diagram meet before they separate
# again, by its first route.
MEETING_POINTS = {"927": "臺北港行政大樓"}

# Routes that get a virtual stop for every single expressway.
SEPARATE_ROADS = frozenset(
    {
        "905",
        "905副",
        "906",
        "909",
        "910",
        "913",
        "923",
        "935",
        "泰山-內湖(直達)",
    }
)

# Those that still share a virtual stop there.
JOINT_ROADS = {"泰山-內湖(直達)": {"台65線", "國道一號"}}

# Ways between two stops on which the buses do not take the expressway, though
# the shape in the source is on it.
ORDINARY_ROADS = {
    "963": {
        ("成州國小", "五股郵局"),
        ("五府千歲", "西雲寺(五股國民運動中心)"),
    },
    "內科通勤專車17": {("劍潭", "基湖站")},
}

# Expressways between two stops where the shape in the source is only a
# straight line, in the order of travel.
GIVEN_ROADS = {
    "968": {
        ("坪林國中", "信義松仁路口(信義)"): (
            "國道五號",
            "國道三號",
            "國道三甲",
            "信義快速道路",
        ),
    },
}


@dataclass(frozen=True)
class Split:
    """Stops with the same name that are to be drawn apart.

    Attributes:
        names: Names of the stops. Virtual stops are called like their roads,
            in alphabetical order.
        ways: The ways that get their own stops. On circular lines, the second
            visit counts as the way back.
    """

    names: frozenset[str]
    ways: frozenset[tuple[str, int]]


MINGSHUI_ROAD = frozenset(
    {
        "明水路一",
        "明水路二",
        "明水路三",
        "大直抽水站",
        "永安里",
        "捷運大直站",
        "植福宮",
        "自強隧道(大直教會)",
    }
)
# The loop at the end of 小11.
BAOZHONG_ROAD = frozenset(
    {
        "寶高產業園區(寶中路)",
        "寶中路",
        "臺灣銀行",
        "寶強路口",
        "新店郵局",
        "捷運七張站",
        "北新國小",
        "寶橋中興路口",
        "寶橋中興路口一",
        "加油站",
    }
)
XIANYAN_ROAD = frozenset(
    {"仙岩公園", "興安宮", "麥田紫藤", "興業里", "興隆公園"}
)
SPLITS = (
    Split(MINGSHUI_ROAD, frozenset({("28", BACK), ("256", BACK)})),
    Split(
        frozenset({"圓山新城一", "力行新村", "圓山新城二"}),
        frozenset({("42", BACK), ("42區", BACK)}),
    ),
    Split(
        frozenset({"新和國小(新和街)", "名揚社區", "天山公園"}),
        frozenset({("576", BACK)}),
    ),
    Split(frozenset({"中山高架、台65線"}), frozenset({("582", BACK)})),
    Split(frozenset({"捷運公館站"}), frozenset({("254區", THERE)})),
    Split(
        frozenset({"中山漢生路口"}),
        frozenset(
            {
                ("265區", THERE),
                ("265區", BACK),
                ("265夜", THERE),
                ("265夜", BACK),
            }
        ),
    ),
    Split(
        frozenset({"捷運忠孝敦化站"}),
        frozenset({("278", BACK), ("278區", BACK)}),
    ),
    # 617副 gets there from the other side.
    Split(
        frozenset({"國防醫學中心"}),
        frozenset({("617", BACK), ("617副", THERE)}),
    ),
    Split(
        frozenset(
            {"興福寮88巷", "海景山莊", "興福寮66巷", "興福寮66巷301號"}
        ),
        frozenset({("631", BACK)}),
    ),
    Split(
        frozenset({"新泰復興路口"}),
        frozenset({("786區", THERE), ("786區", BACK)}),
    ),
    Split(
        frozenset({"三十一號橋"}),
        frozenset({("789", BACK), ("789區", BACK)}),
    ),
    Split(
        frozenset({"北基大仁街", "北基新城", "北基大勇路"}),
        frozenset({("789", BACK), ("789區", BACK)}),
    ),
    Split(frozenset({"景新街口"}), frozenset({("897區", THERE)})),
    Split(
        frozenset({"捷運景安站(景平路)"}),
        frozenset({("982直達", THERE), ("982直達", BACK)}),
    ),
    Split(BAOZHONG_ROAD, frozenset({("小11 經捷運七張站", BACK)})),
    Split(frozenset({"第一銀行"}), frozenset({("市民小巴2", BACK)})),
    Split(XIANYAN_ROAD, frozenset({("市民小巴5", BACK)})),
    Split(frozenset({"社子市場"}), frozenset({("市民小巴12", BACK)})),
    # Only those on Zhongzheng E. Rd., the others are where 837 stops.
    Split(
        frozenset({"竹圍國小"}),
        frozenset(
            {
                ("837副", THERE),
                ("837副", BACK),
                ("837區 主線", THERE),
                ("837區 經竿蓁二街福德宮", THERE),
            }
        ),
    ),
    Split(
        frozenset({"捷運竹圍站", "吉的堡", "御花園", "摩登家族"}),
        frozenset({("837區", THERE)}),
    ),
    Split(
        frozenset(
            {"建國路", "三號公園南興宮", "建國國小", "光明街與國慶街口"}
        ),
        frozenset({("917", BACK)}),
    ),
    Split(
        frozenset(
            {
                "信義松仁路口(信義)",
                "捷運台北101/世貿站(信義)",
                "市政府(松壽)",
                "松壽路口",
                "信義松仁路口(松仁)",
            }
        ),
        frozenset({("968", BACK)}),
    ),
    Split(
        XINDIAN_STATION,
        frozenset({("塗潭假日線", BACK), ("塗潭平日線", BACK)}),
    ),
    Split(frozenset({"民權路口"}), frozenset({("湯泉-十四張-大坪林", BACK)})),
    Split(frozenset({"小南門"}), frozenset({("臺北觀光巴士紅線", BACK)})),
    Split(
        frozenset({"古亭國中", "萬華醫院", "國興社區"}),
        frozenset({("藍29", BACK)}),
    ),
    Split(
        frozenset({"師大綜合大樓", "臺大"}), frozenset({("通勤7", BACK)})
    ),
    Split(
        frozenset({"桃源山莊"}),
        frozenset({("吉林線 幸福小黃", BACK), ("龍崗線 幸福小黃", BACK)}),
    ),
)

# Stops of both directions that are on the same road, which is not obvious
# from their positions.
SAME_ROAD_STOPS = {
    "295": {"臺大國青大樓", "大安運動中心"},
    "295副": {
        "臺大國青大樓",
        "大安運動中心",
        "青峰活動中心",
        "自來水處(辛亥)",
    },
    "小2": {"國立臺灣戲曲學院", "內湖派出所"},
    "瑞芳-內科(基客)": {"區民廣場", "瑞芳火車站"},
    "瑞芳-松山車站(基客)": {"區民廣場", "瑞芳火車站"},
    "紅35區": {"北藝大行政大樓", "北藝大圖書館"},
    "綠2右": {"永貞社區", "中山路口"},
    "綠2左": {"永貞社區", "中山路口"},
    "通勤11": {"和平高中", "捷運六張犁站(基隆路)"},
}

# Stops that the buses pass according to the shape, but that are to be drawn on
# another branch.
NOT_PASSED = {
    "1717 主線": {"捷運劍潭站(北藝中心)"},
    "1717 經小油坑": {"捷運劍潭站(北藝中心)"},
    "982直達": {
        "思源頭前路口",
        "捷運幸福站",
        "仁義里",
        "思源復興路口",
        "臺北醫院",
        "南華路口",
        "尖山腳",
        "捷運秀朗橋站",
        "莊敬中學(復興路)",
        "復興路口",
        "江陵二村",
        "順安街",
        "慈濟醫院",
        "民權工業區",
        "民權路口",
    },
    "982直達新埔線": {
        "思源頭前路口",
        "捷運幸福站",
        "仁義里",
        "思源復興路口",
        "臺北醫院",
    },
    "紅50 經復興北路": {"民權復興路口"},
    "綠11 主線": {"公訓正門"},
    "藍5 不上山": {"吳興街站"},
    "837區": {"幸福社區"},
    "吉林線 幸福小黃": {"鹿窟"},
    "龍崗線 幸福小黃": {"鹿窟"},
    "龍崗線 幸福巴士": {
        "下坪內坑交叉口",
        "桃源谷牛埔",
        "內寮-內坑(桃源谷)",
    },
}

# Stops on a branch that come after those of the other branches.
LATE_STOPS = {
    "311": {"永利路"},
    "918區": {"致理科技大學"},
    "小2": {"達人高中(臺灣戲曲學院)"},
}

# Stops that both directions have to share where they have several in common,
# but in different orders, or where they are far apart.
SHARED_STOPS = {
    "789": {"基隆轉運站"},
    "789區": {"基隆轉運站"},
    "918": {"板橋花市"},
    "918區": {"板橋花市"},
    "968": {"信義快速道路、國道三甲、國道三號、國道五號"},
    "小2": {"國立臺灣戲曲學院"},
    "小2區": {"國立臺灣戲曲學院"},
}

# Routes that do not share a diagram with others of the same number.
SEPARATE_ROUTES = frozenset({"38", "38區"})

# Routes without a common number that still share a diagram, and its title.
SHARED_DIAGRAMS = {
    "新九號停車場-九份老街": "新九號停車場",
    "新九號停車場-水湳洞停車場": "新九號停車場",
    "新九號停車場-黃金博物館": "新九號停車場",
}

# Routes that are the main line of their diagram instead of the first one.
MAIN_ROUTES = frozenset(
    {
        "265經中央路",
        "629汐東捷運先導公車",
        "新九號停車場-水湳洞停車場",
    }
)

# Departure and destination to mark, where those in the source are not the
# stops where the buses start and end. Without a name, both directions count.
MARKED_TERMINI = {
    "28": ("大直", "捷運台北101/世貿站"),
    "576": ("", ""),
    "861 三芝": ("", "捷運淡水站"),
    "879 三芝": ("", "關渡"),
}

# Other stops to mark like termini.
MARKED_STOPS = {
    "懷恩專車S31": {"臺北市懷愛館"},
    "懷恩專車S33": {"臺北市懷愛館"},
    "懷恩專車S34": {"臺北市懷愛館"},
}

# Lines of a diagram from top to bottom, by its first route. Each one is given
# by some stops that follow each other on it. An arrow tells which one is
# meant if there are several with the same name: "→" for those where the buses
# only run from left to right, and "←" for the others. A line starts or ends
# at "|". A stop followed by "…" stands for the line that leaves there and does
# not have any stops. "↩" is the turning point that comes after the last stop.
ROWS: dict[str, tuple[tuple[str, ...], ...]] = {
    "576": (("新店郵局", "寶強路口"), ("民權工業區",)),
    "582": (
        ("立體停車場(五股公有市場)", "（台65線、中山高架）→"),
        ("工商展覽中心",),
        ("（台65線、中山高架）←", "臺北車站(忠孝)"),
    ),
    "789": (("北基大勇路→", "北基新城→"), ("北基新城←", "北基大勇路←")),
    "897": (("中和教會", "捷運景安站"), ("安樂路口",)),
    "837": (
        (
            "竿蓁林(坪頂路)",
            "摩納哥",
            "翡冷翠",
            "玫瑰花苑",
            "淡金路16巷",
        ),
        ("民權路3巷口", "馬偕醫院"),
    ),
    "927": (("八里分駐所", "八里"), ("|", "土地公廟")),
    "982": (("捷運新埔站", "板橋花市", "致理科技大學"),),
    "988": (
        (
            "（台64線）",
            "溪頭里",
            "長江路口",
            "大漢橋",
            "捷運新埔民生站",
            "板橋花市",
        ),
    ),
    "小10": (("|", "岐山", "草湳"), ("貓纜指南宮站",)),
    "棕5": (("水鋼琴社區", "水鋼琴社區"),),
    "貓空左線(動物園)": (("|", "岐山"), ("貓纜指南宮站",)),
    "龍崗線": (("吉林3號橋", "↩"),),
}

# Stops from where the line to the turning point of a loop is to be straight,
# by the first route of the diagram.
STRAIGHT_LINES = {
    "254": ("福和橋(林森路)",),
    "265經中央路": ("壽德新村",),
    "789": ("北基新城",),
    "946": ("陽光街",),
    "吉林線": ("內寮-內坑(桃源谷)",),
    "小7": ("觀景台",),
    "龍崗線": ("內寮-內坑(桃源谷)",),
}

# What to write at the branches of a diagram instead of the names of the
# variants there: the variants that take the branch, and the text.
BRANCH_LABELS = {
    "303": {
        frozenset(
            {"經陽明山", "經陽明山不經菁山里一至大坪尾"}
        ): "經陽明山",
        frozenset(
            {
                "繞駛文化大學、平菁街106巷",
                "繞駛文化大學、平菁街106巷不經菁山里一至大坪尾",
                "上午經文化",
                "下午經文化",
            }
        ): "繞駛文化大學",
        frozenset({"衛星電台至大坪尾"}): "衛星電台至大坪尾",
    },
    "918": {
        frozenset({"三民路不繞黎明", "不繞黎明和三民路"}): "不繞黎明",
        frozenset({"去程繞黎明"}): "去程繞黎明",
        frozenset({"三民路", "三民路不繞黎明"}): "三民路",
    },
    "1717": {
        frozenset(
            {"經捷運劍潭站", "經捷運劍潭站和小油坑"}
        ): "經捷運劍潭站",
        frozenset({"經小油坑", "經捷運劍潭站和小油坑"}): "經小油坑",
    },
    "551": {
        frozenset(
            {"不繞駛行善路經金龍禪寺", "繞駛行善路經金龍寺"}
        ): "經金龍禪寺",
        frozenset(
            {"繞駛行善路不經金龍禪寺", "繞駛行善路經金龍寺"}
        ): "經行善路",
    },
    "小16": {
        frozenset({"經陽明山國小 (平日 06:10)"}): "經陽明山國小",
        frozenset({"經陽明山國小 (平日 11:50、15:25)"}): "經陽明山國小",
        frozenset(
            {
                "經永公路245巷34弄 (平日 08:20)",
                "經永公路245巷34弄、296、350巷",
            }
        ): "經永公路245巷34弄",
        frozenset(
            {
                "經永公路245巷34弄 (平日 10:30、17:40 假日 17:40)",
                "經永公路245巷34弄、296、350、500巷",
            }
        ): "經永公路245巷34弄",
        frozenset(
            {
                "經永公路350巷",
                "經永公路296、350巷",
                "經永公路296、350、500巷",
                "經永公路245巷34弄、296、350巷",
                "經永公路245巷34弄、296、350、500巷",
            }
        ): "經永公路350巷",
        frozenset(
            {
                "經永公路296、350、500巷",
                "經永公路245巷34弄、296、350、500巷",
            }
        ): "經永公路500巷",
    },
    "市民小巴1": {frozenset({"去繞溪山", "返繞溪山"}): "繞溪山"},
    "紅22": {frozenset({"台北港去", "台北港返"}): "台北港"},
}

# Diagrams where nothing else is written at the branches of single variants, by
# the first route.
ONLY_LABELS = frozenset(
    {"303", "918", "1717", "小16", "市民小巴1", "紅22"}
)

# Diagrams where the branches on the left do not start at the edge but right
# before the place that they lead to, by the first route.
SHORT_BRANCHES = frozenset({"920", "966", "967"})


def find_entry(table: Mapping[str, T], route: str, label: str) -> T | None:
    """Look up what a table has for a route, or only for one variant."""
    return table.get(route, table.get(f"{route} {label}"))


def is_listed(names: Set[str], route: str, label: str) -> bool:
    """Tell whether a route, or only one of its variants, is in a set."""
    return route in names or f"{route} {label}" in names
