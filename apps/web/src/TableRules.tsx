import { MahjongTile } from './MahjongTile';

const duoComparison = [
  ['自摸', '对手付一份，加 2 软花', '其余三家各付一份'],
  ['包子／杠后承包', '责任人付一份，加 2 软花', '责任人付三份'],
  ['抢补杠', '补杠者付一份', '补杠者向每位胡家付三份'],
  ['天胡', '对手付 1,000 分', '其余三家各付 1,000 分'],
  ['暗杠', '对手付 20 分', '其余三家各付 10 分'],
  ['花杠', '每套对手付 20 分', '每套其余三家各付 20 分'],
  ['四风归齐', '对手付 10 分', '其余三家各付 10 分'],
  ['同牌打四张', '弃牌者付对手 10 分', '弃牌者向其余三家各付 10 分'],
  ['跟打一圈', '停用', '发起者向其余三家各付 10 分'],
] as const;

export function TableRules({ duo }: { duo: boolean }) {
  return (
    <div className="rules-content">
      <p className="rules-formula">一份胡牌分 =（底分 10 + 可叠加牌型分 + 花数 × 2）× 2</p>
      <p>胡牌时，每家付给每位胡家的分数分别向上取整至 5 的倍数。由一家付三份时，先乘 3 再取整。</p>
      {duo ? (
        <>
          <table className="rules-comparison">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col">双人</th>
                <th scope="col">四人</th>
              </tr>
            </thead>
            <tbody>
              {duoComparison.map(([label, two, four]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{two}</td>
                  <td>{four}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>两种模式的普通点炮均由点炮者付一份。明杠由点杠者付 20 分，补杠由原点碰者付 20 分。</p>
          <p>双人每次胡牌最多加一次 2 软花，取整前加 8 分，不计入小胡的 4 硬花门槛。</p>
        </>
      ) : (
        <>
          <p>
            花数为硬花与软花之和。常见牌型加分有门清 10、对对胡 30、七对和清一色各
            40。多种合法拆法只比较牌型分。并列最高的拆法中，只要有一种不符合压当、边张或独占，就不加这朵软花。
          </p>
          <dl className="rules-payments">
            <dt>胡牌</dt>
            <dd>
              点炮者向每位胡家付一份。自摸由其余三家各付一份。抢补杠由补杠者向每位胡家付三份。三嘴、三清、全球包子和杠后承包胡由责任人付三份。
            </dd>
            <dt>天胡</dt>
            <dd>其余三家各付 1,000 分。</dd>
            <dt>杠分</dt>
            <dd>
              明杠由点杠者付 20 分，补杠由原点碰者付 20 分。暗杠由其余三家各付 10 分，花杠每套各付
              20 分。
            </dd>
            <dt>弃牌计分</dt>
            <dd>
              四风归齐收其余三家各 10 分。跟打一圈和同牌打四张由受罚者向其余三家各付 10
              分。该张被胡时，以上奖罚均不成立。
            </dd>
            <dt>末张</dt>
            <dd>墙空后只能胡或过，包括三嘴、三清特殊胡。最后一张花牌凑成花杠，先计分再流局。</dd>
            <dt>过手胡</dt>
            <dd>放弃点炮胡或抢补杠胡后，自己出牌前只能自摸。放弃自摸不记过手胡。</dd>
          </dl>
        </>
      )}
      <details className="rules-catalog">
        <summary>牌面速查</summary>
        <p>万字、筒点、竹条分别对应万、筒、条。一条以鸟形表示。</p>
        <div className="tile-catalog">
          {(['wan', 'tong', 'tiao'] as const).map((family) => (
            <div className="catalog-row" key={family}>
              <span>{{ wan: '万', tong: '筒', tiao: '条' }[family]}</span>
              <div>
                {Array.from({ length: 9 }, (_, i) => {
                  const id = `${family}-${i + 1}-1`;
                  const label = `${i + 1}${{ wan: '万', tong: '筒', tiao: '条' }[family]}`;
                  return <MahjongTile key={id} tile={{ id, label, family }} />;
                })}
              </div>
            </div>
          ))}
          <div className="catalog-row">
            <span>字</span>
            <div>
              {['东', '南', '西', '北', '中', '发', '白'].map((label, i) => (
                <MahjongTile
                  key={label}
                  tile={{ id: `catalog-${i}`, label, family: i < 4 ? 'wind' : 'flower' }}
                />
              ))}
            </div>
          </div>
          <div className="catalog-row">
            <span>花</span>
            <div>
              {['梅', '兰', '竹', '菊', '春', '夏', '秋', '冬'].map((label, i) => (
                <MahjongTile
                  key={label}
                  tile={{ id: `flower-catalog-${i}`, label, family: 'flower' }}
                />
              ))}
            </div>
          </div>
        </div>
        <p>
          <b>中、发、白均作花牌</b>
          ，放入各家的花牌区。金框表示最新弃牌，副露中的牌位和朝向表示来牌方。
        </p>
      </details>
    </div>
  );
}
