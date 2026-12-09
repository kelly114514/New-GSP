"""后台创作布丰投针课件，要求 Python 3.10 或更新版本及新版 Agent 控制版。"""
import argparse
import json
import pathlib
import subprocess
import time
import uuid


def call(cli, *arguments, params=None):
    command = [str(cli), *arguments]
    data = None
    if params is not None:
        command.append('-')
        data = json.dumps(params, ensure_ascii=False, allow_nan=False)
    process = subprocess.run(command, input=data, encoding='utf-8', capture_output=True,
                             creationflags=subprocess.CREATE_NO_WINDOW, timeout=130)
    reply = json.loads(process.stdout)
    if not reply['ok']:
        error = reply['error']
        detail = error.get('detail', {})
        raise RuntimeError(f"{error['code']}: {error['message']} {detail}")
    return reply['result']


def group(label, steps):
    return {'label': label, 'steps': steps}

def step(tool, alias=None, **args):
    result = {'tool': tool, 'args': args}
    if alias is not None:
        result['as'] = alias
    return result

def coordinate(alias,x,y):
    return step('point',alias,x=x,y=y)

def segment(alias,a,b):
    return step('seg', alias, a=a, b=b)

def hide(*objects):
    return step('hide', hidden=True, objects=objects)

def style(objects, **attributes):
    return step('style', objects=objects, style=attributes)

def label(obj, name):
    return step('label', object=obj, label=name)

def calc(alias, formula, bindings, x=8, y=8):
    return step('calculate',alias,expression=formula,bindings=bindings,x=x,y=y)

def text(alias, content, x, y, width, size, color='#40536b', bold=False, height=None):
    return step('text',alias,text=content,x=x,y=y,width=width,height=height or size+12,
                font={'name':'Microsoft YaHei','size':size,'color':color,'bold':bold})

def point_on(alias, path, x,y):
    return step('point_on_path', alias, path=path, x=x, y=y)

def measure(alias, kind, *objects):
    return step('measure',alias,kind=kind,objects=objects)

def panel():
    geometry = [coordinate('panelTL',606,128), coordinate('panelTR',898,128),
                coordinate('panelBR',898,437), coordinate('panelBL',606,437),
                step('polygon','panel',points=['$panelTL','$panelTR','$panelBR','$panelBL'],mode='fill'),
                style(['$panel'],color='#eaf0f7',fillAlpha=1),hide('$panelTL','$panelTR','$panelBR','$panelBL')]
    return geometry + [
        text('title','撒针估算圆周率',34,28,525,32,'#152f4b',True),
        text('subtitle','布丰投针实验  ·  每层迭代随机投下一根针',36,77,550,16),
        text('fieldHeading','投针区域',36,119,220,18,'#203b55',True),
        text('statsHeading','实验读数',628,150,225,19,'#203b55',True),
        text('estimateTitle','圆周率 π 的估计值',628,265,245,15,'#40536b'),
        text('formula','估计值  =  1.2 × 投针次数 ÷ 相交根数',628,351,258,14),
        text('formula2','针长  =  0.6 × 平行线间距',628,382,258,14),
        text('method','针心的位置与针的方向分别随机取样；每根针最多计一次相交。',36,475,560,14),
        text('guide','双击 N 更改投针次数，双击 S 更换批次。相交根数为零时暂不读估计值。',36,505,845,14),
        step('parameter','N',name='N',value=500,showEdit=True,x=628,y=198),
        step('parameter','S',name='S',value=0,showEdit=True,x=758,y=198),
        step('attributes',objects=['$N','$S'],font={'name':'Microsoft YaHei','size':16,'color':'#27445f'},decimals=0),
        coordinate('legendA',36,452),coordinate('legendB',61,452),
        coordinate('legendC',187,452),coordinate('legendD',212,452),
        segment('legendMiss','$legendA','$legendB'),segment('legendHit','$legendC','$legendD'),
        style(['$legendMiss'],color='#7195b6',width=2),
        style(['$legendHit'],color='#ca603d',width=2),
        hide('$legendA','$legendB','$legendC','$legendD'),
        text('missText','未相交',70,440,95,14),
        text('hitText','相交',221,440,80,14),
    ]

def plan(output):
    guides=[]
    for i, y in enumerate([412,332,252,172]):
        guides += [coordinate(f'L{i}',36,y),coordinate(f'R{i}',570,y),
                   segment(f'line{i}',f'$L{i}',f'$R{i}')]
    guides += [style(['$line0','$line1','$line2','$line3'],color='#a6b4c4',width=1),
             hide(*('$'+side+str(i) for i in range(4) for side in ('L','R'))),
             coordinate('x0',62,412),coordinate('x1',544,412),segment('xPath','$x0','$x1'),
             segment('yPath','$L0','$L3'),segment('dGuide','$L0','$L1'),
             step('coordinate_system','system',origin='$L0',unitX='$dGuide'),
             step('grid',system='$system',kind='square',show=False,showAxes=False),
             coordinate('radiusPoint',60,412),
             step('parameter','zero',name='Z',value=0,x=8,y=8),
             hide('$x0','$x1','$xPath','$yPath','$dGuide','$radiusPoint','$zero')]
    # 三个路径参数分别给出横坐标、纵坐标和方向。S 循环平移取样位置。
    samples = [
        point_on('px','$xPath',210,412),point_on('py','$yPath',36,338),point_on('pa','$xPath',182,412),
        measure('xU','pointvalue','$px','$xPath'),measure('yU','pointvalue','$py','$yPath'),
        measure('aU','pointvalue','$pa','$xPath'),
        calc('sx','u+s*0.61803398875',{'u':'$xU','s':'$batch'}),
        calc('sy','u+s*0.41421356237',{'u':'$yU','s':'$batch'}),
        calc('sa','u+s*0.73205080757',{'u':'$aU','s':'$batch'}),
        calc('xWrapped','s-trunc(s)',{'s':'$sx'}),
        calc('yWrapped','s-trunc(s)',{'s':'$sy'}),
        calc('angle','360*(s-trunc(s))',{'s':'$sa'}),
        step('point_by_value','xPos',path='$xPath',value='$xWrapped'),
        step('point_by_value','yPos',path='$yPath',value='$yWrapped'),
        step('translate','mid',objects=['$xPos'],to='$yPos', **{'from': '$L0'}),
        step('translate','baseTip',objects=['$mid'],to='$radiusPoint', **{'from': '$L0'}),
        step('rotate','a',objects=['$baseTip'],center='$mid',angle='$angle'),
        step('dilate','b',objects=['$a'],center='$mid',factor=-1),
        segment('needle','$a','$b'),
        measure('ordA','ordinate','$a','$system'),measure('ordB','ordinate','$b','$system'),
        calc('hit','trunc(1.000000001+(a+b+abs(a-b))/2)-trunc(0.999999999+(a+b-abs(a-b))/2)',{'a':'$ordA','b':'$ordB'}),
        calc('crossGate','2-h',{'h':'$hit'}),
        step('point_by_value','crossEnd',path='$needle',value='$crossGate'),
        segment('redNeedle','$a','$crossEnd'),
        # 映射先使用上一层的命中值，初值抵消示范针。末层取 countAfter 纳入最后一针。
        calc('countBefore','-h',{'h':'$hit'}),
        calc('countAfter','c+h',{'c':'$countBefore','h':'$hit'}),
        step('plot_point','countPoint',x='$countAfter',y='$zero',system='$system'),
        style(['$needle'],color='#7195b6',width=1),
        style(['$redNeedle'],color='#ca603d',width=2),
        hide(*('$'+key for key in (
            'px py pa xU yU aU batch sx sy sa xWrapped yWrapped angle xPos yPos mid baseTip a b '
            'ordA ordB hit crossGate crossEnd countBefore countAfter'.split())))
    ]
    return [
        group('标题、图例和实验面板',panel()),
        group('绘制等距平行线与取样路径',guides),
        group('由三个随机路径参数构造一根针',[calc('batch','abs(trunc(s))',{'s':'$S'}),*samples]),
        group('随机迭代与累计相交次数',[
            step('iterate',['iteration','needles','redNeedles','countImage'],
                 pre=['$px','$py','$pa','$countBefore'],
                 maps=[['$px','$py','$pa','$countAfter']],
                 parameter='$N',random=True),
            hide('$needle','$redNeedle','$countPoint','$countImage'),
            step('last_iteration_point','counterPoint',image='$countImage'),
            measure('hRaw','abscissa','$counterPoint','$system'),
            hide('$counterPoint','$hRaw'),
            calc('h','round(h)',{'h':'$hRaw'},628,236),
            label('$h','H（相交）'),
            step('attributes',objects=['$h'],decimals=0,valueDisplay='label',
                 font={'name':'Microsoft YaHei','size':16,'color':'#27445f'}),
            # 迭代次数截断并限制在 10 万层。无命中时估计值为未定义。
            calc('depth','trunc(n+0.000000001)',{'n':'$N'}),
            calc('pi','0.6*(d+100000-abs(d-100000))/h+sqrt(sgn(h)-1)',
                 {'d':'$depth','h':'$h'},625,291),
            hide('$depth'),
            step('attributes',objects=['$pi'],decimals=6,valueDisplay='number',
                 font={'name':'Microsoft YaHei','size':32,'bold':True,'color':'#204d72'}),
        ]),
        group('保存原版课件', [step('save',path=str(output))]),
    ]

def create(cli, output):
    started = time.perf_counter()
    instance = call(cli, 'start')['instance']

    def request(method, **params):
        return call(cli, 'call', instance, method, params=params)

    document = lease = None
    try:
        document = request('new')['document']
        lease = request('acquire', document=document)['lease']
        result = request('execute', document=document, lease=lease, id=str(uuid.uuid4()),
                         groups=plan(output), exports=['N', 'h', 'pi'])
        assert result['state'] == 'succeeded' and not result['saved']['dirty']
        page = request('objects', document=document, limit=100, fields=['ref', 'value'])
        quantities = {item['ref']: item.get('value', {}).get('quantity', {}).get('v')
                      for item in page['items']}
        readings = {key: quantities[ref] for key, ref in result['exports'].items()}
        return {'path': result['saved']['path'], **readings}
    finally:
        if lease:
            # 如果该任务暂停，只放弃本示例新建的课件内尚未写入磁盘的修改。
            request('execute', document=document, lease=lease, id=str(uuid.uuid4()),
                    groups=[group('关闭示例课件', [step('close', discard=True)])])
        call(cli, 'stop', instance)
        print(f'运行耗时 {time.perf_counter() - started:.2f} 秒', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cli', type=pathlib.Path, required=True, help='new-gsp-agent.exe 路径')
    parser.add_argument('output', type=pathlib.Path, help='新建的 .gsp 文件路径')
    args = parser.parse_args()
    cli, output = args.cli.resolve(), args.output.resolve()
    if output.suffix.lower() != '.gsp' or output.exists():
        parser.error('请选择尚不存在的 .gsp 目标')
    print(json.dumps(create(cli, output), ensure_ascii=False))


if __name__ == '__main__':
    main()
