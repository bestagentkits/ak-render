type PlaceProps = { id: string; marker: string; title: string; copy: string };

function Place({ id, marker, title, copy }: PlaceProps) {
  return (
    <article id={id} className="place">
      <span data-slot="marker" className="marker">
        {marker}
      </span>
      <h2 data-slot="heading" className="heading">
        {title}
      </h2>
      <p data-slot="copy" className="copy">
        {copy}
      </p>
    </article>
  );
}

export default function Coast() {
  return (
    <main id="coast" className="page" lang="vi">
      <header id="intro" className="intro">
        <span id="edition" className="edition">
          DỌC MIỀN DUYÊN HẢI / 01
        </span>
        <h1 id="title" className="title">
          Một ngày ở Phú Yên
        </h1>
        <p id="subtitle" className="subtitle">
          Từ ánh bình minh trên Mũi Điện đến bữa cơm chiều bên đầm Ô Loan.
        </p>
      </header>
      <img
        id="print"
        className="print"
        src="coast.png"
        alt="Mặt trời lên bên hải đăng và những lớp núi xanh"
      />
      <section id="route" className="route">
        <Place
          id="morning"
          marker="05:30"
          title="Mũi Điện"
          copy="Lên ngọn hải đăng khi trời còn mát. Từ đây nhìn xuống, bãi Môn cong như một vầng trăng."
        />
        <Place
          id="noon"
          marker="11:00"
          title="Gành Đá Đĩa"
          copy="Sóng luồn qua những cột đá bazan. Ghé quán ven đường, gọi một cốc nước mía tắc."
        />
        <Place
          id="evening"
          marker="17:30"
          title="Đầm Ô Loan"
          copy="Chờ nắng tắt phía bên kia đầm. Bữa cơm có sò huyết nướng và một đĩa rau sống thật đầy."
        />
      </section>
    </main>
  );
}
