// Dates identify selected events. Coordinates locate them on the annual political map.
function stage(date, lat, lng, zh, en) {
  return {date, year: Number(date.slice(0, 4)), point: [lat, lng], title: [zh, en]};
}
function campaign(title, bounds, source, stages) {
  return {title, bounds, source, stages, first: stages[0].year, last: stages.at(-1).year};
}

export const campaigns = [
  campaign(['滑鐵盧戰役', 'Waterloo campaign'], [[50.48,4.31],[50.73,4.65]],
    'https://collection.nam.ac.uk/detail.php?acc=1958-11-96--6', [
      stage('1815-06-16',50.51,4.57,'利尼：法軍擊敗普軍','Ligny: French victory over the Prussians'),
      stage('1815-06-16',50.57,4.45,'同日：四臂村交戰','Same day: fighting at Quatre Bras'),
      stage('1815-06-18',50.68,4.41,'滑鐵盧：拿破崙戰敗','Waterloo: Napoleon defeated')
    ]),
  campaign(['諾曼第戰役', 'Normandy campaign'], [[48.79,-0.85],[49.49,0.20]],
    'https://www.canada.ca/en/department-national-defence/services/military-history/history-heritage/casualty-identification-military/normandy-france.html', [
      stage('1944-06-06',49.33,-0.46,'加拿大部隊登陸朱諾海灘','Canadian troops land at Juno Beach'),
      stage('1944-07',49.18,-0.37,'盟軍進入卡昂','Allied troops enter Caen'),
      stage('1944-08',48.81,0.11,'法萊斯包圍圈合攏','The Falaise pocket closes')
    ]),
  campaign(['抗日戰爭初期 · 中國戰場', 'Early Second Sino-Japanese War'], [[29.7,113.7],[35.0,122.1]],
    'https://www.mod.go.jp/asdf/meguro/center/aspw07/6aspw7.pdf', [
      stage('1937-08',31.23,121.47,'淞滬會戰爆發','Battle of Shanghai begins'),
      stage('1937-12',32.06,118.80,'南京陷落','Fall of Nanjing'),
      stage('1938-05',34.20,117.28,'日軍佔領徐州','Japanese forces take Xuzhou'),
      stage('1938-10',30.59,114.31,'武漢陷落','Fall of Wuhan')
    ]),
  campaign(['太平洋戰爭 · 島嶼戰役', 'Pacific island campaigns'], [[-12,121],[29,163]],
    'https://media.defense.gov/2024/Jul/11/2003501540/-1/-1/0/20240711_Scudieri_LTGRichardson_Online_2.PDF', [
      stage('1942-08',-9.43,160.05,'瓜達爾卡納爾島登陸','Landings on Guadalcanal'),
      stage('1944-06',15.18,145.75,'塞班島戰役開始','Battle of Saipan begins'),
      stage('1944-10',11.16,125.01,'盟軍登陸雷伊泰島','Allies land on Leyte'),
      stage('1945-04',26.36,127.75,'沖繩島登陸','Landings on Okinawa')
    ]),
  campaign(['千人遠征 · 義大利統一', 'Expedition of the Thousand'], [[37.6,12.2],[41.1,16.1]],
    'https://openhistorybook.org/expedition-of-the-thousand/en/', [
      stage('1860-05-11',37.80,12.44,'加里波第登陸馬爾薩拉','Garibaldi lands at Marsala'),
      stage('1860-05-27',38.11,13.36,'遠征軍進入巴勒莫','The expedition enters Palermo'),
      stage('1860-07-20',38.22,15.24,'米拉佐戰役','Battle of Milazzo'),
      stage('1860-09-07',40.85,14.27,'加里波第進入拿坡里','Garibaldi enters Naples')
    ])
];

export class CampaignMarkers {
  constructor(map) {
    this.group = L.layerGroup().addTo(map);
  }

  show(campaign, index) {
    if (this.campaign !== campaign) {
      this.group.clearLayers();
      this.campaign = campaign;
      this.markers = (campaign?.stages || []).map((stage, i) =>
        L.marker(stage.point, {interactive: false, keyboard: false, icon: L.divIcon({
          className: 'campaign-marker', html: '<span>' + (i + 1) + '</span>',
          iconSize: [24, 24], iconAnchor: [12, 12]
        })}).addTo(this.group));
    }
    this.markers?.forEach((marker, i) => {
      const element = marker.getElement();
      element.classList.toggle('visited', i < index);
      element.classList.toggle('current', i === index);
      marker.setZIndexOffset(i === index ? 1000 : 0);
    });
  }
}
