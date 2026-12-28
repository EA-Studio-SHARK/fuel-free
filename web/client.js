window.__ModuleLoader__.load({
  id: 'dsh-fuel',
  factory(require) {
    const { createElement } = require('react')
    function FuelPanel() {
      return createElement('iframe', {
        title: 'FUEL',
        src: new URL('dsh-fuel', document.baseURI).href,
        style: { display: 'block', width: '100%', height: '100%', minHeight: '70vh', border: 0 },
      })
    }
    function FuelIcon() {
      return createElement('svg',{width:16,height:16,viewBox:'0 0 32 32','aria-hidden':true},
        createElement('path',{fill:'currentColor',d:'M1 25 11 5h6L7 25zm9 0L20 5h6L16 25zm9 0 7-14h6l-7 14Z'}))
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-fuel' }, FuelPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'dsh-fuel', order: 30, label: 'FUEL',
        }, FuelIcon))
      },
    }
  },
})
