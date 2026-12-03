"""Public course fundamentals, explicitly separate from teacher-published content."""
import re

from flask import current_app

from backend.models import qa

ROWS=[
 {'id':-1,'title':'程序计数器 PC','content':'PC（程序计数器）保存下一条待取指令的地址。顺序执行时按指令长度递增，分支或跳转时装入目标地址。本平台 CPU-EDU-8 使用4位地址、16字节ROM，取指时PC加1；真实处理器的地址步长取决于指令集。','example':'跳转后观察PC改变，下一拍从新地址取指。'},
 {'id':-2,'title':'指令寄存器 IR','content':'IR保存当前取出的指令，控制器根据操作码译码，再决定寄存器、ALU和存储器的操作。IR保存指令内容，PC保存取指地址。','example':'在CPU实验中观察取指后IR变为0x13。'},
 {'id':-3,'title':'算术逻辑单元 ALU','content':'ALU执行加减、与或非、异或、移位等运算，运算结果可写回寄存器；零标志、进位与溢出具有不同含义。具体功能由操作控制输入决定。','example':'74181实验可设置S、M和低有效Cn；ALU8教学模块使用OP。'},
 {'id':-4,'title':'RAM 与 ROM 存储器','content':'RAM支持读写，ROM用于读取预置内容。存储器通过地址选择单元，通过片选和输出使能控制访问。本平台16×8模块有16个8位单元；RAM在有效写控制下由时钟上升沿写入，未使能输出时为Z高阻。','example':'用地址3写入0x2A，再读回验证。'},
 {'id':-5,'title':'寄存器与累加器 ACC','content':'寄存器保存少量二进制状态，通常在有效时钟边沿装入数据。ACC是累加器，常用于保存ALU结果；寄存器使能、复位和装载条件决定数据何时改变。','example':'CPU教学程序13 22 F0依次装入3、加2，ACC最终为5。'},
 {'id':-6,'title':'CPU 取指、译码与执行','content':'CPU反复经历取指、译码和执行：按PC访问指令存储器并装入IR，控制器解释指令，驱动ALU和寄存器完成操作并写回。本平台每条指令三拍，HLT之后保持状态。','example':'程序13 22 F0会在第九拍停机。'},
]


def search(question,top_k=3):
    if not re.search(r'程序计数器|指令寄存器|算术逻辑单元|累加器|寄存器|存储器|取指|译码|(?<![a-z])(?:pc|ir|alu|acc|cpu|ram|rom)(?![a-z])',question,re.IGNORECASE):
        return []
    cache=current_app.extensions['qa_cache']
    with cache.lock:
        index=cache.items.get('core_knowledge')
        if index is None:
            index=qa.build_index('platform-core-v1',ROWS);cache.items['core_knowledge']=index
    matches,_=index.search(question,top_k)
    titles={row['id']:row['title'] for row in ROWS}
    return [{**match,'title':titles[match['knowledge_id']],'source':'平台基础资料','source_type':'platform_core'} for match in matches]
