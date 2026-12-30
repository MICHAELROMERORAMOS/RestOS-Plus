export const themes = [
  ['original','RestOS+ Original','#102f24','#174c36','#f4f6f8','#e7a83e'],
  ['midnight','Medianoche','#101926','#285da9','#192537','#96c6ff',true],
  ['ocean','Océano','#103654','#0965a9','#edf6fc','#68c9eb'],
  ['emerald','Esmeralda','#083e39','#007562','#e7f6f1','#58dfc1'],
  ['graphite','Grafito','#272b34','#49556b','#eceff4','#b2bfd4'],
  ['clay','Terracota','#603225','#a33e22','#fcf1e8','#ffb07e'],
  ['gold','Oro y carbón','#161512','#785417','#292720','#f4ce79',true],
  ['wine','Borgoña','#501c32','#90254c','#fbf0f3','#ffadc6'],
  ['nordic','Nórdico','#344e60','#406477','#eff5f7','#afdeef'],
  ['coffee','Café','#432c24','#794b32','#f5ede3','#eeb985'],
  ['royal','Púrpura real','#372051','#6d38a5','#f5effc','#d2afff'],
  ['contrast','Alto contraste','#000000','#151515','#080808','#ffdf32',true],
].map(([id,name,side,brand,bg,accent,dark=false]) => ({id,name,side,brand,bg,accent,dark}))

export function resolveTheme(extra, location) {
  const appearance = extra?.appearance
  const id = (location && appearance?.branches?.[location]) || appearance?.company
  return themes.find(t => t.id === id) || themes[0]
}

export function changeTheme(extra, location, id) {
  if (!(location && id === '') && !themes.some(t => t.id === id)) throw Error('Tema desconocido')
  const appearance = {...extra?.appearance}
  if (location) {
    const branches = {...appearance.branches}
    if (id) branches[location] = id
    else delete branches[location]
    appearance.branches = branches
  } else appearance.company = id
  return {...extra, appearance}
}
