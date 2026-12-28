import { useEffect, useState } from 'react';

type StopProps = { id: string; hour: string; label: string; note: string };

function Stop({ id, hour, label, note }: StopProps) {
  return (
    <article id={id} className="stop">
      <span data-slot="hour" className="hour">
        {hour}
      </span>
      <h2 data-slot="label" className="label">
        {label}
      </h2>
      <p data-slot="note" className="note">
        {note}
      </p>
    </article>
  );
}

function fare(count: number) {
  return count * 80 - (count === 3 ? 20 : 0);
}

export default function Route() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const button = document.getElementById('reserve');
    function reserve() {
      setCount((n) => Math.min(n + 1, 3));
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setCount(0);
    }
    button?.addEventListener('click', reserve);
    window.addEventListener('keydown', onKey);
    return () => {
      button?.removeEventListener('click', reserve);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => {
    const status = document.getElementById('status');
    const price = count ? `${fare(count)}.000` : '0';
    if (status) status.textContent = `${count} vé · ${price} đ`;
  }, [count]);

  return (
    <main id="route" className="page" lang="vi">
      <header id="top" className="top">
        <span id="stamp" className="stamp">
          CHUYẾN TÀU 01 / ĐÀ NẴNG — HUẾ
        </span>
        <h1 id="title" className="title">
          Qua đèo Hải Vân
        </h1>
        <p id="intro" className="intro">
          Một chuyến tàu chậm, những ô cửa nhìn ra biển.
        </p>
      </header>
      <section id="stations" className="stations">
        <Stop
          id="start"
          hour="07:50"
          label="Đà Nẵng"
          note="Mua một ly cà phê sữa đá trước khi lên tàu."
        />
        <Stop
          id="bay"
          hour="09:10"
          label="Lăng Cô"
          note="Nhìn thuyền chài lướt qua làn nước xanh biếc."
        />
        <Stop id="end" hour="11:00" label="Huế" note="Đi bộ từ ga đến hàng bún bò ven sông." />
      </section>
      <span id="fare" className="reserve">
        80.000 đ/vé · Giảm 20.000 đ cho nhóm 3 người
      </span>
    </main>
  );
}
